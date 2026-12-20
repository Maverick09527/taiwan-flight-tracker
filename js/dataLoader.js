/**
 * 載入機場座標與航班資料（優先透過後端 /api/flights 取得 TDX 即時資料，失敗則自動降級）
 */
export async function loadAviationData() {
  const airportsRes = await fetch('data/airports.json');
  if (!airportsRes.ok) {
    throw new Error('無法載入機場座標資料');
  }
  const airports = await airportsRes.json();

  try {
    const apiRes = await fetch('/api/flights', { cache: 'no-store' });
    if (apiRes.ok) {
      const payload = await apiRes.json();
      return {
        airports: payload.airports || airports,
        flights: payload.flights || [],
        source: payload.source || 'mock',
        sourceMessage: payload.message || '',
        updatedAt: payload.updatedAt || '',
      };
    }
  } catch (_) {
    // 若非透過 server.py 開啟，改為直接讀取靜態 flights.json
  }

  const flightsRes = await fetch('data/flights.json');
  if (!flightsRes.ok) {
    throw new Error('無法載入航班資料');
  }
  const flights = await flightsRes.json();
  return {
    airports,
    flights,
    source: 'mock',
    sourceMessage: '目前使用本地模擬時刻表',
    updatedAt: '',
  };
}

/**
 * 向後端 /api/track 查詢指定航班的 OpenSky 即時高度與速度
 */
export async function fetchFlightTelemetry(flightNo) {
  const res = await fetch(`/api/track?flight=${encodeURIComponent(flightNo)}`, {
    cache: 'no-store',
  });
  if (!res.ok) {
    throw new Error('無法取得即時雷達資訊');
  }
  return res.json();
}

/**
 * 將 "HH:MM" 轉換為當天自 00:00 起的總分鐘數
 */
function toMinutes(timeStr) {
  const [hours, minutes] = timeStr.split(':').map(Number);
  return hours * 60 + minutes;
}

/**
 * 篩選出指定機場在「當下往後 windowMinutes 分鐘內」的航班，並依時間先後排序
 * @param {Array} flights
 * @param {string} airportCode - e.g. 'TPE' or 'KHH'
 * @param {'departures'|'arrivals'} direction
 * @param {Date} now
 * @param {number} windowMinutes
 */
export function getUpcomingFlights(
  flights,
  airportCode,
  direction,
  now = new Date(),
  windowMinutes = 120
) {
  const nowMinutes = now.getHours() * 60 + now.getMinutes();

  return flights
    .filter((flight) => {
      if (direction === 'departures') {
        return flight.origin === airportCode;
      }
      return flight.destination === airportCode;
    })
    .map((flight) => {
      const flightMinutes = toMinutes(flight.time);
      // 處理跨午夜情況 (例如現在 23:10，查詢 00:25 的航班)
      const diffMinutes = (flightMinutes - nowMinutes + 1440) % 1440;
      return { ...flight, diffMinutes };
    })
    .filter((flight) => flight.diffMinutes >= 0 && flight.diffMinutes <= windowMinutes)
    .sort((a, b) => a.diffMinutes - b.diffMinutes);
}

/**
 * 格式化顯示時間區間字串 (例如 "15:30 ~ 17:30")
 */
export function formatTimeWindow(now = new Date(), windowMinutes = 120) {
  const end = new Date(now.getTime() + windowMinutes * 60 * 1000);
  const fmt = (d) =>
    `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return `${fmt(now)} ~ ${fmt(end)}`;
}
