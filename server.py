import csv
import json
import math
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

TAIWAN_TZ = timezone(timedelta(hours=8))


def taiwan_now() -> datetime:
    return datetime.now(TAIWAN_TZ)

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
CACHE_TTL_SECONDS = 300
OPENSKY_CACHE_TTL_SECONDS = 25

IATA_TO_ICAO = {
    "CI": "CAL",
    "BR": "EVA",
    "JX": "SJX",
    "IT": "TTW",
    "AE": "MDA",
    "B7": "UIA",
    "CX": "CPA",
    "SQ": "SIA",
    "KE": "KAL",
    "OZ": "AAR",
    "JL": "JAL",
    "NH": "ANA",
    "MM": "APJ",
    "TR": "TGW",
    "AK": "AXM",
    "VN": "HVN",
    "VJ": "VJC",
    "TG": "THA",
    "PR": "PAL",
    "5J": "CEB",
    "NX": "AMU",
    "MU": "CES",
    "CA": "CCA",
    "CZ": "CSN",
    "EK": "UAE",
    "KL": "KLM",
    "UA": "UAL",
    "DL": "DAL",
    "ZE": "ESR",
    "LJ": "JNA",
    "TW": "TWB",
    "7C": "JJA",
    "BX": "ABL",
    "UO": "HKE",
    "HX": "CRK",
    "HB": "HGB",
    "OD": "MXD",
    "FD": "AIQ",
    "VZ": "TVJ",
    "D7": "XAX",
    "QZ": "AWQ",
    "SL": "TLM",
}

AIRLINE_NAMES = {
    "CI": "中華航空",
    "BR": "長榮航空",
    "JX": "星宇航空",
    "IT": "台灣虎航",
    "AE": "華信航空",
    "B7": "立榮航空",
    "CX": "國泰航空",
    "SQ": "新加坡航空",
    "KE": "大韓航空",
    "OZ": "韓亞航空",
    "JL": "日本航空",
    "NH": "全日空",
    "MM": "樂桃航空",
    "TR": "酷航",
    "AK": "亞洲航空",
    "VN": "越南航空",
    "VJ": "越捷航空",
    "TG": "泰國航空",
    "PR": "菲律賓航空",
    "5J": "宿霧太平洋航空",
    "NX": "澳門航空",
    "MU": "中國東方航空",
    "CA": "中國國際航空",
    "CZ": "中國南方航空",
    "EK": "阿聯酋航空",
    "KL": "荷蘭皇家航空",
    "UA": "聯合航空",
    "DL": "達美航空",
}

_token_cache = {"access_token": None, "expires_at": 0.0}
_tdx_flight_cache = {"data": None, "fetched_at": 0.0}
_opensky_cache = {"states": [], "fetched_at": 0.0}
_adsbfi_cache = {"aircraft": [], "fetched_at": 0.0}
_opensky_track_cache = {}
_world_airports_cache = None

OPENFLIGHTS_URL = "https://raw.githubusercontent.com/jpatokal/openflights/master/data/airports.dat"
OPENFLIGHTS_LOCAL_PATH = DATA_DIR / "openflights_airports.dat"
TDX_CACHE_PATH = DATA_DIR / "tdx_cache.json"
_tdx_lock = threading.Lock()


def load_env(env_path: Path) -> None:
    """讀取根目錄 .env 檔案到環境變數"""
    if not env_path.exists():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        os.environ.setdefault(key.strip(), val.strip().strip('"').strip("'"))


def load_airports() -> dict:
    with (DATA_DIR / "airports.json").open("r", encoding="utf-8") as f:
        return json.load(f)


def save_airports(airports: dict) -> None:
    with (DATA_DIR / "airports.json").open("w", encoding="utf-8") as f:
        json.dump(airports, f, ensure_ascii=False, indent=2)


def get_world_airports_index() -> dict:
    """載入全球 7,600+ 機場對照索引（初次使用時從 OpenFlights 下載並快取於 data/）"""
    global _world_airports_cache
    if _world_airports_cache is not None:
        return _world_airports_cache

    if not OPENFLIGHTS_LOCAL_PATH.exists():
        req = urllib.request.Request(OPENFLIGHTS_URL)
        with urllib.request.urlopen(req, timeout=15) as resp:
            OPENFLIGHTS_LOCAL_PATH.write_bytes(resp.read())

    index = {}
    with OPENFLIGHTS_LOCAL_PATH.open("r", encoding="utf-8", errors="replace") as f:
        reader = csv.reader(f)
        for row in reader:
            if len(row) < 8:
                continue
            iata = row[4].strip().upper()
            if not iata or iata == r"\N" or len(iata) != 3:
                continue
            try:
                lat = float(row[6])
                lon = float(row[7])
            except ValueError:
                continue
            index[iata] = {
                "iata": iata,
                "name": row[1].strip() or iata,
                "city": row[2].strip() or row[1].strip() or iata,
                "country": row[3].strip(),
                "lat": round(lat, 4),
                "lon": round(lon, 4),
            }

    _world_airports_cache = index
    return index


def resolve_missing_airports(raw_records: list, airports: dict) -> dict:
    """檢查 TDX 航班中的起降機場，若未收錄於 airports.json 則自動查表新增並寫回檔案"""
    needed_codes = set()
    for item in raw_records:
        for key in ("DepartureAirportID", "ArrivalAirportID"):
            code = (item.get(key) or "").strip().upper()
            if code and code not in airports:
                needed_codes.add(code)

    if not needed_codes:
        return airports

    try:
        world_index = get_world_airports_index()
    except Exception as exc:
        print(f"[Airport Auto-Add] 無法載入全球機場索引: {exc}")
        return airports

    added = []
    for code in sorted(needed_codes):
        if code in world_index:
            airports[code] = world_index[code]
            added.append(code)

    if added:
        save_airports(airports)
        print(f"[Airport Auto-Add] 已自動新增 {len(added)} 座機場至 airports.json: {', '.join(added)}")

    return airports


def load_mock_flights() -> list:
    with (DATA_DIR / "flights.json").open("r", encoding="utf-8") as f:
        return json.load(f)


def estimate_duration(origin_code: str, dest_code: str, airports: dict) -> str:
    """當 TDX 未提供航程時間時，依起降機場大圓距離估算"""
    orig = airports.get(origin_code)
    dest = airports.get(dest_code)
    if not orig or not dest:
        return "待確認"

    lat1, lon1 = math.radians(orig["lat"]), math.radians(orig["lon"])
    lat2, lon2 = math.radians(dest["lat"]), math.radians(dest["lon"])
    dlat = lat2 - lat1
    dlon = lon2 - lon1
    a = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    km = 6371.0 * 2 * math.asin(math.sqrt(a))

    total_minutes = int(round((km / 820.0) * 60 + 25))
    hours, mins = divmod(total_minutes, 60)
    return f"~{hours}h {mins:02d}m"


def urlopen_with_retry(req: urllib.request.Request, timeout: int = 12, retries: int = 2) -> bytes:
    """呼叫外部 API 時若遇 429/5xx，自動退避重試"""
    for attempt in range(retries + 1):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read()
        except urllib.error.HTTPError as exc:
            if exc.code in (429, 500, 502, 503, 504) and attempt < retries:
                wait_sec = 2.0 * (attempt + 1)
                print(f"[TDX Retry] HTTP {exc.code}，等待 {wait_sec:.0f} 秒後重試...")
                time.sleep(wait_sec)
                continue
            raise


def get_tdx_token(client_id: str, client_secret: str) -> str:
    now = time.time()
    if _token_cache["access_token"] and now < _token_cache["expires_at"] - 60:
        return _token_cache["access_token"]

    token_url = "https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token"
    body = urllib.parse.urlencode(
        {
            "grant_type": "client_credentials",
            "client_id": client_id,
            "client_secret": client_secret,
        }
    ).encode("utf-8")

    req = urllib.request.Request(
        token_url,
        data=body,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    raw_bytes = urlopen_with_retry(req, timeout=10, retries=2)
    payload = json.loads(raw_bytes.decode("utf-8"))

    _token_cache["access_token"] = payload["access_token"]
    _token_cache["expires_at"] = now + int(payload.get("expires_in", 86400))
    return _token_cache["access_token"]


def parse_hhmm(iso_or_str: str | None) -> str | None:
    if not iso_or_str:
        return None
    try:
        dt = datetime.fromisoformat(iso_or_str.replace("Z", "+00:00"))
        return dt.strftime("%H:%M")
    except ValueError:
        if len(iso_or_str) >= 5 and iso_or_str[2] == ":":
            return iso_or_str[:5]
        return None


def fetch_tdx_airport_fids(airport_code: str, token: str) -> list:
    records = []
    for idx, kind in enumerate(("Departure", "Arrival")):
        if idx > 0:
            time.sleep(1.2)
        url = (
            f"https://tdx.transportdata.tw/api/basic/v2/Air/FIDS/Airport/"
            f"{kind}/{airport_code}?%24format=JSON"
        )
        req = urllib.request.Request(
            url,
            headers={
                "Authorization": f"Bearer {token}",
                "Accept": "application/json",
            },
        )
        raw_bytes = urlopen_with_retry(req, timeout=12, retries=2)
        items = json.loads(raw_bytes.decode("utf-8"))
        for item in items:
            item["_FlyType"] = "D" if kind == "Departure" else "A"
            records.append(item)
    return records


def normalize_tdx_records(raw_records: list, airports: dict) -> list:
    normalized = []
    seen = set()
    today_str = taiwan_now().strftime("%Y-%m-%d")

    for item in raw_records:
        if item.get("IsCargo"):
            continue

        flight_date = (item.get("FlightDate") or "").strip()
        if flight_date and flight_date < today_str:
            continue

        fly_type = item.get("_FlyType") or item.get("FlyType")
        airline_id = (item.get("AirlineID") or "").strip().upper()
        raw_num = str(item.get("FlightNumber") or "").strip().upper()
        flight_no = raw_num if raw_num.startswith(airline_id) else f"{airline_id}{raw_num}"

        origin = (item.get("DepartureAirportID") or "").strip().upper()
        destination = (item.get("ArrivalAirportID") or "").strip().upper()
        if not flight_no or not origin or not destination:
            continue

        if fly_type == "D":
            time_str = parse_hhmm(
                item.get("EstimatedDepartureTime") or item.get("ScheduleDepartureTime")
            )
            remark = (item.get("DepartureRemark") or "").strip()
        else:
            time_str = parse_hhmm(
                item.get("EstimatedArrivalTime") or item.get("ScheduleArrivalTime")
            )
            remark = (item.get("ArrivalRemark") or "").strip()

        if not time_str:
            continue

        dedup_key = (flight_no, origin, destination, time_str)
        if dedup_key in seen:
            continue
        seen.add(dedup_key)

        terminal = str(item.get("Terminal") or "").strip()
        gate = str(item.get("Gate") or "").strip()
        gate_label = None
        if terminal and gate:
            gate_label = f"T{terminal} · Gate {gate}"
        elif gate:
            gate_label = f"Gate {gate}"
        elif terminal:
            gate_label = f"T{terminal}"

        aircraft = (item.get("AcType") or item.get("AircraftType") or "").strip() or "未提供機型"

        normalized.append(
            {
                "flightNo": flight_no,
                "airline": AIRLINE_NAMES.get(airline_id, airline_id or "航空公司"),
                "origin": origin,
                "destination": destination,
                "time": time_str,
                "duration": estimate_duration(origin, destination, airports),
                "aircraft": aircraft,
                "gate": gate_label,
                "status": remark,
            }
        )

    return normalized


def load_tdx_disk_cache() -> dict | None:
    if not TDX_CACHE_PATH.exists():
        return None
    try:
        cached = json.loads(TDX_CACHE_PATH.read_text(encoding="utf-8"))
        if cached.get("date") != taiwan_now().strftime("%Y-%m-%d"):
            return None
        return cached
    except Exception:
        return None


def save_tdx_disk_cache(payload: dict, fetched_at: float) -> None:
    try:
        wrapper = {
            "date": taiwan_now().strftime("%Y-%m-%d"),
            "fetched_at": fetched_at,
            "payload": payload,
        }
        TDX_CACHE_PATH.write_text(json.dumps(wrapper, ensure_ascii=False), encoding="utf-8")
    except Exception:
        pass


def get_flights_payload() -> dict:
    client_id = os.environ.get("TDX_CLIENT_ID", "").strip()
    client_secret = os.environ.get("TDX_CLIENT_SECRET", "").strip()

    if not client_id or not client_secret or "your_client_id" in client_id:
        return {
            "source": "mock",
            "message": "尚未設定 TDX 金鑰，目前使用本地模擬時刻表",
            "flights": load_mock_flights(),
        }

    with _tdx_lock:
        now = time.time()
        if _tdx_flight_cache["data"] and (now - _tdx_flight_cache["fetched_at"] < CACHE_TTL_SECONDS):
            return _tdx_flight_cache["data"]

        disk_cache = load_tdx_disk_cache()
        if disk_cache and (now - float(disk_cache.get("fetched_at", 0)) < CACHE_TTL_SECONDS):
            _tdx_flight_cache["data"] = disk_cache["payload"]
            _tdx_flight_cache["fetched_at"] = float(disk_cache["fetched_at"])
            return _tdx_flight_cache["data"]

        try:
            airports = load_airports()
            token = get_tdx_token(client_id, client_secret)
            tpe_raw = fetch_tdx_airport_fids("TPE", token)
            time.sleep(1.2)
            khh_raw = fetch_tdx_airport_fids("KHH", token)
            combined_raw = tpe_raw + khh_raw
            airports = resolve_missing_airports(combined_raw, airports)
            flights = normalize_tdx_records(combined_raw, airports)

            if not flights:
                raise ValueError("TDX 回傳航班清單為空")

            payload = {
                "source": "tdx",
                "updatedAt": taiwan_now().strftime("%H:%M:%S"),
                "airports": airports,
                "flights": flights,
            }
            _tdx_flight_cache["data"] = payload
            _tdx_flight_cache["fetched_at"] = now
            save_tdx_disk_cache(payload, now)
            return payload
        except Exception as exc:
            if _tdx_flight_cache["data"]:
                print(f"[TDX Stale Cache] 更新失敗（{type(exc).__name__}），續用上次 TDX 快取資料")
                return _tdx_flight_cache["data"]
            if disk_cache and disk_cache.get("payload"):
                print(f"[TDX Disk Cache] 連線失敗（{type(exc).__name__}），續用今日磁碟快取")
                return disk_cache["payload"]
            print(f"[TDX Fallback] 無法取得即時資料，改用本地時刻表: {exc}")
            return {
                "source": "mock",
                "message": f"TDX 連線失敗（{type(exc).__name__}），已自動切換為本地時刻表",
                "flights": load_mock_flights(),
            }


def build_callsign_candidates(flight_no: str) -> set[str]:
    """將 IATA 航班號 (如 CI104 / JX002) 轉為可能的 ICAO 無線電呼號 (如 CAL104 / SJX2)"""
    clean = flight_no.strip().upper()
    if len(clean) < 3:
        return {clean}

    iata_prefix = clean[:2]
    num_part = clean[2:]
    num_no_zero = num_part.lstrip("0") or num_part

    prefixes = {iata_prefix}
    if iata_prefix in IATA_TO_ICAO:
        prefixes.add(IATA_TO_ICAO[iata_prefix])

    candidates = set()
    for p in prefixes:
        candidates.add(f"{p}{num_part}")
        candidates.add(f"{p}{num_no_zero}")
    return candidates


def fetch_opensky_states() -> list:
    now = time.time()
    if _opensky_cache["states"] and (now - _opensky_cache["fetched_at"] < OPENSKY_CACHE_TTL_SECONDS):
        return _opensky_cache["states"]

    url = "https://opensky-network.org/api/states/all?lamin=15&lomin=110&lamax=40&lomax=142"
    req = urllib.request.Request(
        url,
        headers={"Accept": "application/json", "User-Agent": "Mozilla/5.0"},
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        payload = json.loads(resp.read().decode("utf-8"))

    states = payload.get("states") or []
    _opensky_cache["states"] = states
    _opensky_cache["fetched_at"] = now
    return states


def fetch_adsbfi_aircraft() -> list:
    """備援 ADS-B 雷達來源（opendata.adsb.fi，雲端主機亦穩定可連）"""
    now = time.time()
    if _adsbfi_cache["aircraft"] and (now - _adsbfi_cache["fetched_at"] < OPENSKY_CACHE_TTL_SECONDS):
        return _adsbfi_cache["aircraft"]

    url = "https://opendata.adsb.fi/api/v2/lat/24/lon/121/dist/250"
    req = urllib.request.Request(
        url,
        headers={"Accept": "application/json", "User-Agent": "Mozilla/5.0"},
    )
    with urllib.request.urlopen(req, timeout=12) as resp:
        payload = json.loads(resp.read().decode("utf-8"))

    aircraft = payload.get("aircraft") or payload.get("ac") or []
    _adsbfi_cache["aircraft"] = aircraft
    _adsbfi_cache["fetched_at"] = now
    return aircraft


def fetch_opensky_track(icao24: str) -> list:
    """向 OpenSky 取得該架飛機的真實已飛行軌跡點 [[lat, lon], ...]"""
    if not icao24:
        return []
    now = time.time()
    cached = _opensky_track_cache.get(icao24)
    if cached and (now - cached["fetched_at"] < 60):
        return cached["path"]

    url = f"https://opensky-network.org/api/tracks/all?icao24={urllib.parse.quote(icao24)}&time=0"
    try:
        req = urllib.request.Request(url, headers={"Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=8) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
        raw_path = payload.get("path") or []
        points = []
        for wp in raw_path:
            if len(wp) >= 3 and wp[1] is not None and wp[2] is not None:
                points.append([round(float(wp[1]), 4), round(float(wp[2]), 4)])
        _opensky_track_cache[icao24] = {"path": points, "fetched_at": now}
        return points
    except Exception:
        return []


def track_flight_telemetry(flight_no: str) -> dict:
    clean_flight = (flight_no or "").strip().upper()
    if not clean_flight:
        return {"found": False, "reason": "未指定航班編號"}
    if not re.fullmatch(r"[A-Z0-9]{2,10}", clean_flight):
        return {"found": False, "reason": "航班編號格式不正確"}

    candidates = build_callsign_candidates(clean_flight)
    opensky_err = None
    try:
        states = fetch_opensky_states()
        for st in states:
            callsign = (st[1] or "").strip().upper()
            if not callsign or callsign not in candidates:
                continue

            lon = st[5]
            lat = st[6]
            if lat is None or lon is None:
                continue

            alt_m = st[7] if st[7] is not None else st[13]
            vel_ms = st[9]
            heading = st[10]
            vrate_ms = st[11]
            on_ground = bool(st[8])
            track_path = fetch_opensky_track(st[0])

            return {
                "found": True,
                "flightNo": clean_flight,
                "callsign": callsign,
                "icao24": st[0],
                "lat": round(lat, 4),
                "lon": round(lon, 4),
                "onGround": on_ground,
                "altitudeM": round(alt_m) if alt_m is not None else None,
                "altitudeFt": round(alt_m * 3.28084) if alt_m is not None else None,
                "speedKmh": round(vel_ms * 3.6) if vel_ms is not None else None,
                "speedKts": round(vel_ms * 1.94384) if vel_ms is not None else None,
                "heading": round(heading) if heading is not None else None,
                "verticalRateFpm": round(vrate_ms * 196.85) if vrate_ms is not None else None,
                "trackPath": track_path,
                "radarSource": "opensky",
            }
    except Exception as exc:
        opensky_err = exc

    # 若 OpenSky 在雲端主機超時/被擋，改用 adsb.fi 備援雷達
    try:
        adsb_list = fetch_adsbfi_aircraft()
        for ac in adsb_list:
            callsign = (ac.get("flight") or "").strip().upper()
            if not callsign or callsign not in candidates:
                continue

            lat = ac.get("lat")
            lon = ac.get("lon")
            if lat is None or lon is None:
                continue

            alt_raw = ac.get("alt_baro")
            on_ground = alt_raw == "ground"
            alt_ft = int(round(float(alt_raw))) if isinstance(alt_raw, (int, float)) else None
            alt_m = round(alt_ft * 0.3048) if alt_ft is not None else None

            gs_kts = ac.get("gs")
            speed_kts = round(float(gs_kts)) if isinstance(gs_kts, (int, float)) else None
            speed_kmh = round(speed_kts * 1.852) if speed_kts is not None else None

            track_deg = ac.get("track")
            heading = round(float(track_deg)) if isinstance(track_deg, (int, float)) else None

            baro_rate = ac.get("baro_rate")
            vrate_fpm = round(float(baro_rate)) if isinstance(baro_rate, (int, float)) else None

            return {
                "found": True,
                "flightNo": clean_flight,
                "callsign": callsign,
                "icao24": ac.get("hex"),
                "lat": round(float(lat), 4),
                "lon": round(float(lon), 4),
                "onGround": on_ground,
                "altitudeM": alt_m,
                "altitudeFt": alt_ft,
                "speedKmh": speed_kmh,
                "speedKts": speed_kts,
                "heading": heading,
                "verticalRateFpm": vrate_fpm,
                "trackPath": [],
                "radarSource": "adsb.fi",
            }
    except Exception as adsb_exc:
        if opensky_err:
            return {
                "found": False,
                "reason": f"雷達連線失敗（OpenSky: {type(opensky_err).__name__}, adsb.fi: {type(adsb_exc).__name__}）",
            }
        return {
            "found": False,
            "reason": f"雷達連線失敗（{type(adsb_exc).__name__}）",
        }

    return {
        "found": False,
        "flightNo": flight_no,
        "reason": "班機尚未起飛，或目前不在台灣周邊雷達覆蓋範圍內",
    }


class AppHandler(SimpleHTTPRequestHandler):
    ALLOWED_STATIC_PREFIXES = ("/css/", "/js/", "/data/", "/assets/")
    ALLOWED_ROOT_FILES = ("/", "/index.html", "/slides-demo.html", "/slides.html")

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(BASE_DIR), **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
        super().end_headers()

    def is_allowed_static_path(self, path: str) -> bool:
        """僅允許存取前端必要的靜態資源，封鎖 .env、.py、隱藏檔等敏感檔案"""
        normalized = urllib.parse.unquote(path)
        if ".." in normalized or normalized.startswith("/.") or "/." in normalized:
            return False
        if normalized in self.ALLOWED_ROOT_FILES:
            return True
        if normalized == "/data/tdx_cache.json":
            return False
        return normalized.startswith(self.ALLOWED_STATIC_PREFIXES) and not normalized.endswith(".dat")

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/flights":
            payload = get_flights_payload()
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if parsed.path == "/api/track":
            params = urllib.parse.parse_qs(parsed.query)
            flight_no = (params.get("flight") or [""])[0]
            payload = track_flight_telemetry(flight_no)
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if not self.is_allowed_static_path(parsed.path):
            self.send_error(403, "Forbidden")
            return

        super().do_GET()


def main():
    load_env(BASE_DIR / ".env")
    port = int(os.environ.get("PORT", "8080"))
    default_host = "0.0.0.0" if os.environ.get("RENDER") else "127.0.0.1"
    host = os.environ.get("HOST", default_host)
    server = ThreadingHTTPServer((host, port), AppHandler)
    print(f"Taiwan Flight Tracker 伺服器已啟動：http://{host}:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n伺服器已停止")
        server.server_close()


if __name__ == "__main__":
    main()
