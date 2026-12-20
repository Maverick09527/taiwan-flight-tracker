import {
  loadAviationData,
  getUpcomingFlights,
  formatTimeWindow,
  fetchFlightTelemetry,
} from './dataLoader.js';
import { FlightMap } from './map.js';

const state = {
  airports: {},
  flights: [],
  selectedAirport: null,
  direction: 'departures',
  selectedFlightNo: null,
  searchQuery: '',
  selectedAirline: 'ALL',
  aircraftOnly: false,
};

const els = {
  sidebar: document.getElementById('sidebar'),
  airportIata: document.getElementById('airport-iata'),
  airportName: document.getElementById('airport-name'),
  airportSubtitle: document.getElementById('airport-subtitle'),
  timeWindowLabel: document.getElementById('time-window-label'),
  tabDepartures: document.getElementById('tab-departures'),
  tabArrivals: document.getElementById('tab-arrivals'),
  countDepartures: document.getElementById('count-departures'),
  countArrivals: document.getElementById('count-arrivals'),
  flightList: document.getElementById('flight-list'),
  routeBanner: document.getElementById('route-banner'),
  routeBannerText: document.getElementById('route-banner-text'),
  resetViewBtn: document.getElementById('reset-view-btn'),
  closeSidebarBtn: document.getElementById('close-sidebar-btn'),
  liveClock: document.getElementById('live-clock'),
  quickAirportBtns: document.querySelectorAll('.quick-airport-btn'),
  dataSourcePill: document.getElementById('data-source-pill'),
  dataSourceText: document.getElementById('data-source-text'),
  liveTrackToggle: document.getElementById('live-track-toggle'),
  liveTrackLabel: document.getElementById('live-track-label'),
  telemetryCard: document.getElementById('telemetry-card'),
  telemetryTitle: document.getElementById('telemetry-title'),
  telemetryStatus: document.getElementById('telemetry-status'),
  telemetryBody: document.getElementById('telemetry-body'),
  airlineFilter: document.getElementById('airline-filter'),
  searchInput: document.getElementById('search-input'),
  clearSearchBtn: document.getElementById('clear-search-btn'),
  aircraftOnlyToggle: document.getElementById('aircraft-only-toggle'),
};

state.liveTrackingEnabled = true;

const flightMap = new FlightMap('map');

async function init() {
  startClock();

  try {
    const { airports, flights, source, sourceMessage, updatedAt } = await loadAviationData();
    state.airports = airports;
    state.flights = flights;

    updateDataSourceBadge(source, sourceMessage, updatedAt);
    updateLiveTrackToggleUI();
    flightMap.renderTaiwanAirports(airports, handleSelectAirport);
    bindEvents();
  } catch (err) {
    console.error(err);
    els.flightList.innerHTML = `
      <div class="empty-state">
        <p>無法載入時刻表資料，請確認網站是透過本機伺服器開啟。</p>
      </div>
    `;
  }
}

function updateDataSourceBadge(source, message, updatedAt) {
  if (source === 'tdx') {
    els.dataSourcePill.classList.add('is-live');
    els.dataSourceText.textContent = updatedAt ? `TDX 即時 (${updatedAt})` : 'TDX 即時動態';
    els.dataSourcePill.title = '資料來源：交通部 TDX 運輸資料流通服務平台';
  } else {
    els.dataSourcePill.classList.remove('is-live');
    els.dataSourceText.textContent = '本地時刻表';
    els.dataSourcePill.title = message || '目前使用本地模擬時刻表';
  }
}

function startClock() {
  const update = () => {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const ss = String(now.getSeconds()).padStart(2, '0');
    els.liveClock.textContent = `${hh}:${mm}:${ss}`;
  };
  update();
  setInterval(update, 1000);
}

function bindEvents() {
  els.tabDepartures.addEventListener('click', () => handleSwitchDirection('departures'));
  els.tabArrivals.addEventListener('click', () => handleSwitchDirection('arrivals'));

  els.quickAirportBtns.forEach((btn) => {
    btn.addEventListener('click', () => handleSelectAirport(btn.dataset.airport));
  });

  els.resetViewBtn.addEventListener('click', () => {
    state.selectedFlightNo = null;
    els.routeBanner.classList.add('hidden');
    hideTelemetryCard();
    flightMap.resetToTaiwanView();
    updateSelectedCardUI();
  });

  els.closeSidebarBtn.addEventListener('click', () => {
    state.selectedAirport = null;
    state.selectedFlightNo = null;
    els.sidebar.classList.add('is-collapsed');
    els.routeBanner.classList.add('hidden');
    hideTelemetryCard();
    flightMap.setActiveHub(null);
    flightMap.resetToTaiwanView();
    updateQuickButtonsUI();
  });

  els.liveTrackToggle.addEventListener('click', () => {
    state.liveTrackingEnabled = !state.liveTrackingEnabled;
    updateLiveTrackToggleUI();
    if (!state.liveTrackingEnabled) {
      hideTelemetryCard();
      flightMap.clearLiveAircraft();
      const flight = state.flights.find((f) => f.flightNo === state.selectedFlightNo);
      if (flight) {
        const originAp = state.airports[flight.origin];
        const destAp = state.airports[flight.destination];
        if (originAp && destAp) flightMap.drawFlightRoute(originAp, destAp);
      }
    } else if (state.selectedFlightNo) {
      const flight = state.flights.find((f) => f.flightNo === state.selectedFlightNo);
      const originAp = flight ? state.airports[flight.origin] : null;
      const destAp = flight ? state.airports[flight.destination] : null;
      loadAndShowTelemetry(state.selectedFlightNo, originAp, destAp);
    }
  });

  els.airlineFilter.addEventListener('change', () => {
    state.selectedAirline = els.airlineFilter.value;
    renderSidebar();
  });

  els.searchInput.addEventListener('input', () => {
    state.searchQuery = els.searchInput.value.trim();
    els.clearSearchBtn.classList.toggle('hidden', state.searchQuery.length === 0);
    renderSidebar();
  });

  els.clearSearchBtn.addEventListener('click', () => {
    state.searchQuery = '';
    els.searchInput.value = '';
    els.clearSearchBtn.classList.add('hidden');
    els.searchInput.focus();
    renderSidebar();
  });

  els.aircraftOnlyToggle.addEventListener('change', () => {
    state.aircraftOnly = els.aircraftOnlyToggle.checked;
    renderSidebar();
  });
}

function handleSelectAirport(iata) {
  state.selectedAirport = iata;
  state.selectedFlightNo = null;
  state.searchQuery = '';
  state.selectedAirline = 'ALL';
  els.searchInput.value = '';
  els.clearSearchBtn.classList.add('hidden');

  els.sidebar.classList.remove('is-collapsed');
  els.routeBanner.classList.add('hidden');
  hideTelemetryCard();
  flightMap.setActiveHub(iata);
  flightMap.resetToTaiwanView();
  updateQuickButtonsUI();
  renderSidebar();
}

function handleSwitchDirection(direction) {
  if (state.direction === direction) return;
  state.direction = direction;
  state.selectedFlightNo = null;
  els.routeBanner.classList.add('hidden');
  hideTelemetryCard();
  flightMap.resetToTaiwanView();

  els.tabDepartures.classList.toggle('active', direction === 'departures');
  els.tabArrivals.classList.toggle('active', direction === 'arrivals');
  els.tabDepartures.setAttribute('aria-selected', String(direction === 'departures'));
  els.tabArrivals.setAttribute('aria-selected', String(direction === 'arrivals'));

  renderSidebar();
}

function renderSidebar() {
  const airport = state.airports[state.selectedAirport];
  if (!airport) return;

  const now = new Date();
  const departures = getUpcomingFlights(state.flights, airport.iata, 'departures', now, 120);
  const arrivals = getUpcomingFlights(state.flights, airport.iata, 'arrivals', now, 120);

  els.airportIata.textContent = airport.iata;
  els.airportName.textContent = airport.name;
  els.airportSubtitle.textContent = `${airport.city} · 點擊登機證即可在地圖畫出航線`;
  els.timeWindowLabel.textContent = formatTimeWindow(now, 120);

  els.countDepartures.textContent = departures.length;
  els.countArrivals.textContent = arrivals.length;

  const activeList = state.direction === 'departures' ? departures : arrivals;
  populateAirlineFilter(activeList);

  const query = state.searchQuery.toLowerCase();
  const filteredList = activeList.filter((flight) => {
    if (state.aircraftOnly && (!flight.aircraft || flight.aircraft === '未提供機型')) {
      return false;
    }
    if (state.selectedAirline !== 'ALL' && flight.airline !== state.selectedAirline) {
      return false;
    }
    if (!query) return true;

    const originAp = state.airports[flight.origin] || {};
    const destAp = state.airports[flight.destination] || {};
    const searchable = [
      flight.flightNo,
      flight.airline,
      flight.origin,
      flight.destination,
      originAp.city,
      destAp.city,
      flight.aircraft,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();

    return searchable.includes(query);
  });

  if (activeList.length === 0) {
    els.flightList.innerHTML = `
      <div class="empty-state">
        <p>目前往後 2 小時內（${escapeHTML(formatTimeWindow(now, 120))}）尚無${
      state.direction === 'departures' ? '出發' : '抵達'
    }航班。</p>
      </div>
    `;
    return;
  }

  if (filteredList.length === 0) {
    els.flightList.innerHTML = `
      <div class="empty-state">
        <p>找不到符合目前搜尋或航空篩選條件的航班。</p>
        <button id="reset-filter-btn" class="clear-filter-btn" type="button">清除篩選條件</button>
      </div>
    `;
    const resetFilterBtn = document.getElementById('reset-filter-btn');
    if (resetFilterBtn) {
      resetFilterBtn.addEventListener('click', () => {
        state.searchQuery = '';
        state.selectedAirline = 'ALL';
        state.aircraftOnly = false;
        els.searchInput.value = '';
        els.aircraftOnlyToggle.checked = false;
        els.clearSearchBtn.classList.add('hidden');
        renderSidebar();
      });
    }
    return;
  }

  els.flightList.innerHTML = filteredList.map((f) => createBoardingPassHTML(f)).join('');

  els.flightList.querySelectorAll('.boarding-pass').forEach((card) => {
    card.addEventListener('click', () => {
      const flightNo = card.dataset.flightNo;
      const flight = filteredList.find((item) => item.flightNo === flightNo);
      if (!flight) return;

      if (state.selectedFlightNo === flightNo) {
        state.selectedFlightNo = null;
        els.routeBanner.classList.add('hidden');
        hideTelemetryCard();
        flightMap.resetToTaiwanView();
      } else {
        state.selectedFlightNo = flightNo;
        const originAp = state.airports[flight.origin];
        const destAp = state.airports[flight.destination];
        if (!originAp || !destAp) {
          const missingCode = !originAp ? flight.origin : flight.destination;
          els.routeBannerText.textContent = `${flight.flightNo}：尚未收錄機場 ${missingCode} 座標`;
          els.routeBanner.classList.remove('hidden');
          flightMap.clearRoute();
        } else {
          els.routeBannerText.textContent = `${flight.flightNo}：${originAp.city} (${originAp.iata}) ✈ ${destAp.city} (${destAp.iata})`;
          els.routeBanner.classList.remove('hidden');
          flightMap.drawFlightRoute(originAp, destAp);
        }

        if (state.liveTrackingEnabled) {
          loadAndShowTelemetry(flight.flightNo, originAp, destAp);
        } else {
          hideTelemetryCard();
        }
      }
      updateSelectedCardUI();
    });
  });
}

function populateAirlineFilter(flights) {
  const airlines = [...new Set(flights.map((f) => f.airline).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b, 'zh-Hant')
  );

  if (state.selectedAirline !== 'ALL' && !airlines.includes(state.selectedAirline)) {
    state.selectedAirline = 'ALL';
  }

  els.airlineFilter.innerHTML = [
    `<option value="ALL">全部航空 (${flights.length})</option>`,
    ...airlines.map((name) => {
      const count = flights.filter((f) => f.airline === name).length;
      const safeName = escapeHTML(name);
      return `<option value="${safeName}">${safeName} (${count})</option>`;
    }),
  ].join('');

  els.airlineFilter.value = state.selectedAirline;
}

function escapeHTML(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getAircraftImage(aircraft) {
  if (!aircraft || aircraft === '未提供機型') return null;
  const code = aircraft.toUpperCase();
  if (/(A350|A359|A35K|350|359)/.test(code)) return '/assets/aircraft/a350.jpg';
  if (/(A330|A332|A333|A339|330|333|339)/.test(code)) return '/assets/aircraft/a330.jpg';
  if (/(A320|A321|A319|320|321|32N|32Q)/.test(code)) return '/assets/aircraft/a320.jpg';
  if (/(777|77W|772|773)/.test(code)) return '/assets/aircraft/b777.jpg';
  if (/(787|788|789|78X|781)/.test(code)) return '/assets/aircraft/b787.jpg';
  if (/(737|738|739|7M8)/.test(code)) return '/assets/aircraft/b737.jpg';
  if (/(747|744|748)/.test(code)) return '/assets/aircraft/b747.jpg';
  if (/(ATR|AT7)/.test(code)) return '/assets/aircraft/atr72.jpg';
  return null;
}

function getAirlineTheme(flightNo) {
  const prefix = flightNo.slice(0, 2).toUpperCase();
  if (['CI', 'BR', 'JX', 'IT', 'CX'].includes(prefix)) {
    return prefix.toLowerCase();
  }
  return 'default';
}

function getGateLabel(flight) {
  const num = parseInt(flight.flightNo.replace(/\D/g, ''), 10) || 1;
  const hub = state.selectedAirport || flight.origin;
  if (hub === 'KHH') {
    const gateNo = 21 + (num % 12);
    return `國際線 · Gate ${gateNo}`;
  }
  const isT2 = flight.flightNo.startsWith('BR') || flight.flightNo.startsWith('JX');
  const terminal = isT2 ? 'T2' : 'T1';
  const piers = isT2 ? ['C', 'D'] : ['A', 'B'];
  const pier = piers[num % 2];
  const gateNo = 1 + (num % 9);
  return `${terminal} · Gate ${pier}${gateNo}`;
}

function formatCountdown(diffMinutes, direction) {
  const action = direction === 'departures' ? '起飛' : '抵達';
  if (diffMinutes <= 15) {
    return { text: `即將${action}`, isSoon: true };
  }
  return { text: `${diffMinutes} 分鐘後${action}`, isSoon: false };
}

function createBoardingPassHTML(flight) {
  const originAp = state.airports[flight.origin] || { iata: flight.origin, city: flight.origin };
  const destAp = state.airports[flight.destination] || {
    iata: flight.destination,
    city: flight.destination,
  };
  const isSelected = state.selectedFlightNo === flight.flightNo;
  const theme = getAirlineTheme(flight.flightNo);
  const gateLabel = flight.gate || getGateLabel(flight);
  const countdown = formatCountdown(flight.diffMinutes, state.direction);
  const aircraftImg = getAircraftImage(flight.aircraft);
  const bgStyle = aircraftImg ? `style="--aircraft-bg: url('${aircraftImg}')"` : '';

  const safeFlightNo = escapeHTML(flight.flightNo);
  const safeAirline = escapeHTML(flight.airline);
  const safeTime = escapeHTML(flight.time);
  const safeDuration = escapeHTML(flight.duration);
  const safeAircraft = escapeHTML(flight.aircraft);
  const safeGate = escapeHTML(gateLabel);
  const safeOrigIata = escapeHTML(originAp.iata);
  const safeOrigCity = escapeHTML(originAp.city);
  const safeDestIata = escapeHTML(destAp.iata);
  const safeDestCity = escapeHTML(destAp.city);

  return `
    <article
      class="boarding-pass ${isSelected ? 'is-selected' : ''} ${aircraftImg ? 'has-aircraft-bg' : ''}"
      data-flight-no="${safeFlightNo}"
      data-airline-theme="${escapeHTML(theme)}"
      ${bgStyle}
    >
      <div class="bp-header">
        <div class="bp-header-left">
          <span class="bp-pass-label">Boarding Pass</span>
          <div class="bp-airline">
            <span class="bp-flight-no">${safeFlightNo}</span>
            <span>${safeAirline}</span>
          </div>
        </div>
        <div class="bp-header-right">
          <span class="bp-time">${safeTime}</span>
          <span class="bp-countdown ${countdown.isSoon ? 'is-soon' : ''}">${escapeHTML(countdown.text)}</span>
        </div>
      </div>

      <div class="bp-paper-area">
        <div class="bp-body">
          <div class="bp-route">
            <div class="bp-airport">
              <span class="bp-iata">${safeOrigIata}</span>
              <span class="bp-city">${safeOrigCity}</span>
            </div>

            <div class="bp-connector">
              <div class="bp-plane-line">✈</div>
              <span class="bp-duration-pill">${safeDuration}</span>
            </div>

            <div class="bp-airport dest">
              <span class="bp-iata">${safeDestIata}</span>
              <span class="bp-city">${safeDestCity}</span>
            </div>
          </div>
        </div>

        <div class="bp-divider">
          <span class="bp-notch-left"></span>
          <span class="bp-notch-right"></span>
        </div>

        <div class="bp-footer">
          <div class="bp-meta-group">
            <div class="bp-meta-item">
              <span class="bp-meta-label">機型 Aircraft</span>
              <span class="bp-meta-value">${safeAircraft}</span>
            </div>
            <div class="bp-meta-item">
              <span class="bp-meta-label">航廈 / 登機門</span>
              <span class="bp-meta-value">${safeGate}</span>
            </div>
          </div>
          <div class="bp-stub-right">
            <span class="bp-selected-tag">ROUTE ACTIVE</span>
            <div class="bp-barcode" aria-hidden="true"></div>
          </div>
        </div>
      </div>
    </article>
  `;
}

function updateSelectedCardUI() {
  els.flightList.querySelectorAll('.boarding-pass').forEach((card) => {
    card.classList.toggle('is-selected', card.dataset.flightNo === state.selectedFlightNo);
  });
}

function updateQuickButtonsUI() {
  els.quickAirportBtns.forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.airport === state.selectedAirport);
  });
}

function updateLiveTrackToggleUI() {
  els.liveTrackToggle.classList.toggle('is-active', state.liveTrackingEnabled);
  els.liveTrackLabel.textContent = state.liveTrackingEnabled ? '即時追蹤：開' : '即時追蹤：關';
}

function hideTelemetryCard() {
  els.telemetryCard.classList.add('hidden');
  els.telemetryBody.innerHTML = '';
}

async function loadAndShowTelemetry(flightNo, originAp = null, destAp = null) {
  els.telemetryCard.classList.remove('hidden');
  els.telemetryTitle.textContent = flightNo;
  els.telemetryStatus.textContent = '雷達搜尋中...';
  els.telemetryStatus.className = 'telemetry-status';
  els.telemetryBody.innerHTML = '<div class="telemetry-empty">正在向 OpenSky 查詢即時高度與速度...</div>';

  try {
    const data = await fetchFlightTelemetry(flightNo);
    // 若使用者已切換別的航班，忽略過期回應
    if (state.selectedFlightNo !== flightNo || !state.liveTrackingEnabled) return;

    if (!data.found) {
      els.telemetryStatus.textContent = '無即時訊號';
      els.telemetryBody.innerHTML = `<div class="telemetry-empty">${escapeHTML(
        data.reason || '目前無法追蹤到空中訊號'
      )}</div>`;
      flightMap.clearLiveAircraft();
      return;
    }

    els.telemetryTitle.textContent = `${flightNo} (${data.callsign})`;
    els.telemetryStatus.textContent = data.onGround ? '地面滑行中' : '空中飛行中';
    els.telemetryStatus.className = `telemetry-status ${data.onGround ? '' : 'is-airborne'}`;

    const altStr = data.altitudeFt != null ? `${data.altitudeFt.toLocaleString()} ft` : '--';
    const altSub = data.altitudeM != null ? `${data.altitudeM.toLocaleString()} m` : '';
    const spdStr = data.speedKmh != null ? `${data.speedKmh} km/h` : '--';
    const spdSub = data.speedKts != null ? `${data.speedKts} kts` : '';
    const hdgStr = data.heading != null ? `${data.heading}°` : '--';
    const vrStr =
      data.verticalRateFpm != null
        ? `${data.verticalRateFpm > 0 ? '+' : ''}${data.verticalRateFpm} fpm`
        : '--';

    els.telemetryBody.innerHTML = `
      <div class="telemetry-item">
        <span class="telemetry-label">高度 Altitude</span>
        <strong class="telemetry-value">${altStr}</strong>
        <span class="telemetry-sub">${altSub}</span>
      </div>
      <div class="telemetry-item">
        <span class="telemetry-label">速度 Ground Speed</span>
        <strong class="telemetry-value">${spdStr}</strong>
        <span class="telemetry-sub">${spdSub}</span>
      </div>
      <div class="telemetry-item">
        <span class="telemetry-label">航向 Heading</span>
        <strong class="telemetry-value">${hdgStr}</strong>
      </div>
      <div class="telemetry-item">
        <span class="telemetry-label">垂直速率 V/S</span>
        <strong class="telemetry-value">${vrStr}</strong>
      </div>
    `;

    flightMap.showLiveAircraft(data, originAp, destAp);
  } catch (err) {
    if (state.selectedFlightNo !== flightNo) return;
    els.telemetryStatus.textContent = '查詢失敗';
    els.telemetryBody.innerHTML = '<div class="telemetry-empty">無法取得雷達資料，請稍後再試</div>';
    flightMap.clearLiveAircraft();
  }
}

init();
