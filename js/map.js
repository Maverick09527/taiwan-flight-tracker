const TAIWAN_CENTER = [23.75, 120.95];
const TAIWAN_ZOOM = 8;

function escapeHTML(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export class FlightMap {
  constructor(containerId) {
    this.map = L.map(containerId, {
      center: TAIWAN_CENTER,
      zoom: TAIWAN_ZOOM,
      zoomControl: false,
    });

    L.control.zoom({ position: 'bottomright' }).addTo(this.map);

    // 使用 Esri World Street Map 免費圖磚（穩定支援縮放、無需 API Key）
    L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
      {
        attribution: 'Tiles &copy; Esri',
        minZoom: 2,
        maxZoom: 17,
      }
    ).addTo(this.map);

    this.hubMarkers = {};
    this.routeLayer = L.layerGroup().addTo(this.map);
    this.liveAircraftLayer = L.layerGroup().addTo(this.map);
    this.animationFrameId = null;
  }

  /**
   * 在地圖上標示桃園 (TPE) 與小港 (KHH) 國際機場
   */
  renderTaiwanAirports(airports, onSelectAirport) {
    Object.values(airports)
      .filter((ap) => ap.isTaiwanHub)
      .forEach((ap) => {
        const icon = L.divIcon({
          className: '',
          html: `
            <div class="airport-marker-wrap" data-iata="${ap.iata}">
              <div class="airport-marker-icon">✈</div>
              <div class="airport-marker-label">${ap.iata} ${ap.city}</div>
            </div>
          `,
          iconSize: [0, 0],
        });

        const marker = L.marker([ap.lat, ap.lon], { icon }).addTo(this.map);
        marker.on('click', () => onSelectAirport(ap.iata));
        this.hubMarkers[ap.iata] = marker;
      });
  }

  /**
   * 更新目前選中的台灣機場標記高亮狀態
   */
  setActiveHub(iata) {
    document.querySelectorAll('.airport-marker-wrap').forEach((el) => {
      el.classList.toggle('active', el.dataset.iata === iata);
    });
  }

  /**
   * 畫出出發地與目的地之間的弧形曲線，並自動調整地圖視角
   */
  drawFlightRoute(originAirport, destAirport) {
    this.clearRoute();
    if (!originAirport || !destAirport) return;

    const startLat = originAirport.lat;
    const startLon = originAirport.lon;
    const endLat = destAirport.lat;
    let endLon = destAirport.lon;

    // 跨太平洋航線經度展開處理，避免曲線繞過歐洲
    if (endLon - startLon < -180) {
      endLon += 360;
    } else if (endLon - startLon > 180) {
      endLon -= 360;
    }

    const curvePoints = this.createBezierCurve([startLat, startLon], [endLat, endLon], 60);

    // 外層深色描邊（讓黃色航線在淺色地圖上清晰不刺眼，無螢光效果）
    L.polyline(curvePoints, {
      color: '#1e2328',
      weight: 5,
      opacity: 0.75,
    }).addTo(this.routeLayer);

    // 內層 Flightradar24 風格金黃色航線
    L.polyline(curvePoints, {
      color: '#f5b400',
      weight: 2.8,
      opacity: 1,
    }).addTo(this.routeLayer);

    // 標示非台灣端的機場節點
    const remoteAirport = originAirport.isTaiwanHub ? destAirport : originAirport;
    const remoteLon = originAirport.isTaiwanHub ? endLon : startLon;

    const remoteIcon = L.divIcon({
      className: '',
      html: `<div class="dest-marker-dot"></div>`,
      iconSize: [14, 14],
      iconAnchor: [7, 7],
    });

    L.marker([remoteAirport.lat, remoteLon], { icon: remoteIcon })
      .bindTooltip(`${escapeHTML(remoteAirport.iata)} · ${escapeHTML(remoteAirport.city)}`, {
        permanent: true,
        direction: 'top',
        offset: [0, -8],
      })
      .addTo(this.routeLayer);

    const bounds = L.latLngBounds(curvePoints);
    this.map.fitBounds(bounds, {
      padding: [70, 70],
      maxZoom: 7,
      animate: true,
      duration: 0.7,
    });

    this.startPlaneAnimation(curvePoints);
  }

  /**
   * 讓小飛機沿著航線曲線持續飛行，並依切線方向自動旋轉機頭
   */
  startPlaneAnimation(curvePoints) {
    if (!curvePoints || curvePoints.length < 2) return;

    const planeIcon = L.divIcon({
      className: '',
      html: `
        <div class="route-plane-marker">
          <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true">
            <path
              d="M21 16v-2l-8-5V3.5c0-.83-.67-1.5-1.5-1.5S10 2.67 10 3.5V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z"
              fill="#f5b400"
              stroke="#14171a"
              stroke-width="1.2"
              stroke-linejoin="round"
            />
          </svg>
        </div>
      `,
      iconSize: [26, 26],
      iconAnchor: [13, 13],
    });

    const planeMarker = L.marker(curvePoints[0], {
      icon: planeIcon,
      interactive: false,
      zIndexOffset: 500,
    }).addTo(this.routeLayer);

    const durationMs = 5500;
    const startTime = performance.now();
    const totalSegments = curvePoints.length - 1;

    const animate = (now) => {
      const progress = ((now - startTime) % durationMs) / durationMs;
      const exactIndex = progress * totalSegments;
      const idx = Math.min(Math.floor(exactIndex), totalSegments - 1);
      const frac = exactIndex - idx;

      const p1 = curvePoints[idx];
      const p2 = curvePoints[idx + 1];
      const lat = p1[0] + (p2[0] - p1[0]) * frac;
      const lon = p1[1] + (p2[1] - p1[1]) * frac;

      planeMarker.setLatLng([lat, lon]);

      // 依麥卡托投影比例計算機頭旋轉角度（SVG 預設朝上 0°）
      const dLat = p2[0] - p1[0];
      const dLon = (p2[1] - p1[1]) * Math.cos((lat * Math.PI) / 180);
      const angleDeg = (Math.atan2(dLon, dLat) * 180) / Math.PI;

      const el = planeMarker.getElement();
      const iconWrap = el ? el.querySelector('.route-plane-marker') : null;
      if (iconWrap) {
        iconWrap.style.transform = `rotate(${angleDeg}deg)`;
      }

      this.animationFrameId = requestAnimationFrame(animate);
    };

    this.animationFrameId = requestAnimationFrame(animate);
  }

  /**
   * 計算二次貝茲曲線座標點，讓航線呈現自然弧度
   */
  createBezierCurve(start, end, steps = 60) {
    const [lat1, lon1] = start;
    const [lat2, lon2] = end;

    const midLat = (lat1 + lat2) / 2;
    const midLon = (lon1 + lon2) / 2;

    const dLat = lat2 - lat1;
    const dLon = lon2 - lon1;
    const dist = Math.sqrt(dLat * dLat + dLon * dLon);

    // 依距離調整曲線拱起高度
    const offset = Math.min(dist * 0.22, 16);
    const ctrlLat = midLat + (dLon >= 0 ? offset : -offset) * 0.5 + offset * 0.35;
    const ctrlLon = midLon - (dLat >= 0 ? offset : -offset) * 0.2;

    const points = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const lat =
        (1 - t) * (1 - t) * lat1 + 2 * (1 - t) * t * ctrlLat + t * t * lat2;
      const lon =
        (1 - t) * (1 - t) * lon1 + 2 * (1 - t) * t * ctrlLon + t * t * lon2;
      points.push([lat, lon]);
    }
    return points;
  }

  /**
   * 顯示即時追蹤到的飛機與其已飛行的綠色路徑，並移除原本的黃色預計曲線
   */
  showLiveAircraft(telemetry, originAirport = null, destAirport = null) {
    this.clearPlannedRoute();
    this.clearLiveAircraft();
    if (!telemetry || !telemetry.found || telemetry.lat == null || telemetry.lon == null) {
      return;
    }

    let pathPoints = [];
    if (Array.isArray(telemetry.trackPath) && telemetry.trackPath.length >= 2) {
      pathPoints = telemetry.trackPath.map(([ptLat, ptLon]) => [ptLat, ptLon]);
      pathPoints.push([telemetry.lat, telemetry.lon]);
    } else if (originAirport) {
      let endLon = telemetry.lon;
      if (endLon - originAirport.lon < -180) endLon += 360;
      else if (endLon - originAirport.lon > 180) endLon -= 360;
      pathPoints = this.createBezierCurve(
        [originAirport.lat, originAirport.lon],
        [telemetry.lat, endLon],
        45
      );
    }

    if (pathPoints.length >= 2) {
      // 跨換日線經度展開
      for (let i = 1; i < pathPoints.length; i++) {
        while (pathPoints[i][1] - pathPoints[i - 1][1] < -180) pathPoints[i][1] += 360;
        while (pathPoints[i][1] - pathPoints[i - 1][1] > 180) pathPoints[i][1] -= 360;
      }

      L.polyline(pathPoints, {
        color: '#14171a',
        weight: 5,
        opacity: 0.7,
      }).addTo(this.liveAircraftLayer);

      L.polyline(pathPoints, {
        color: '#22c55e',
        weight: 3,
        opacity: 1,
      }).addTo(this.liveAircraftLayer);
    }

    if (originAirport && !originAirport.isTaiwanHub) {
      const originDot = L.divIcon({
        className: '',
        html: `<div class="dest-marker-dot"></div>`,
        iconSize: [12, 12],
        iconAnchor: [6, 6],
      });
      L.marker([originAirport.lat, originAirport.lon], { icon: originDot })
        .bindTooltip(`${escapeHTML(originAirport.iata)} · ${escapeHTML(originAirport.city)}`, {
          permanent: true,
          direction: 'top',
          offset: [0, -8],
        })
        .addTo(this.liveAircraftLayer);
    }

    const liveLat =
      pathPoints.length >= 2 ? pathPoints[pathPoints.length - 1][0] : telemetry.lat;
    const liveLon =
      pathPoints.length >= 2 ? pathPoints[pathPoints.length - 1][1] : telemetry.lon;

    const heading = telemetry.heading ?? 0;
    const liveIcon = L.divIcon({
      className: '',
      html: `
        <div class="live-aircraft-marker" style="transform: rotate(${heading}deg);">
          <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true">
            <path
              d="M21 16v-2l-8-5V3.5c0-.83-.67-1.5-1.5-1.5S10 2.67 10 3.5V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z"
              fill="#22c55e"
              stroke="#14171a"
              stroke-width="1.3"
              stroke-linejoin="round"
            />
          </svg>
        </div>
      `,
      iconSize: [28, 28],
      iconAnchor: [14, 14],
    });

    const altText = telemetry.altitudeFt != null ? `${telemetry.altitudeFt.toLocaleString()} ft` : '--';
    const spdText = telemetry.speedKmh != null ? `${telemetry.speedKmh} km/h` : '--';

    L.marker([liveLat, liveLon], {
      icon: liveIcon,
      zIndexOffset: 700,
    })
      .bindTooltip(`即時位置 · ${escapeHTML(telemetry.callsign)}<br>${escapeHTML(altText)} · ${escapeHTML(spdText)}`, {
        permanent: true,
        direction: 'top',
        offset: [0, -14],
      })
      .addTo(this.liveAircraftLayer);

    const fitPoints = [...pathPoints, [liveLat, liveLon]];
    if (destAirport && destAirport.isTaiwanHub) {
      fitPoints.push([destAirport.lat, destAirport.lon]);
    }
    if (fitPoints.length >= 2) {
      this.map.fitBounds(L.latLngBounds(fitPoints), {
        padding: [70, 70],
        maxZoom: 8,
        animate: true,
        duration: 0.7,
      });
    }
  }

  clearLiveAircraft() {
    this.liveAircraftLayer.clearLayers();
  }

  clearPlannedRoute() {
    if (this.animationFrameId !== null) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }
    this.routeLayer.clearLayers();
  }

  clearRoute() {
    this.clearPlannedRoute();
    this.clearLiveAircraft();
  }

  resetToTaiwanView() {
    this.clearRoute();
    this.map.flyTo(TAIWAN_CENTER, TAIWAN_ZOOM, { duration: 0.65 });
  }
}
