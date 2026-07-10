// UMass Building Busyness Tracker Application Logic

// UMass Campus Pond Coordinates (Center of campus)
const CAMPUS_POND_COORDS = { lat: 42.3898, lng: -72.5282 };

// ---------- Claude's Busyness Simulation Curves ----------
function scheduleWindow(schedule, date) {
  const day = date.getDay();
  const key = (day === 0) ? "sunday" : (day === 6) ? "saturday" : "weekday";
  return schedule[key];
}

function isOpenNow(building, date) {
  const win = scheduleWindow(building.schedule, date);
  if (win === "24h") return true;
  if (win === "event" || win === null) return false;
  const hour = date.getHours() + date.getMinutes() / 60;
  return hour >= win[0] && hour < win[1];
}

function gaussianBump(hour, center, sigma, height) {
  return height * Math.exp(-((hour - center) ** 2) / (2 * sigma * sigma));
}

function baseCurve(cat, hour, isWeekend) {
  switch (cat) {
    case "dining":
      return 12 + gaussianBump(hour, 8, 1.1, 55) + gaussianBump(hour, 12.5, 1.3, 78) + gaussianBump(hour, 18, 1.4, 70);
    case "library": {
      const peak = isWeekend ? 15 : 20;
      const rampHeight = isWeekend ? 45 : 82;
      return 8 + gaussianBump(hour, peak, 5.5, rampHeight);
    }
    case "athletics":
      return 6 + gaussianBump(hour, 7, 1.3, 26) + gaussianBump(hour, 17.5, 2.2, isWeekend ? 40 : 68);
    case "campus-life":
      return 10 + gaussianBump(hour, 12.5, 3.2, isWeekend ? 30 : 55);
    case "admin":
    case "health":
      return isWeekend ? 3 : 6 + gaussianBump(hour, 11, 2.6, 48);
    case "historic":
      return isWeekend ? 4 : 5 + gaussianBump(hour, 13, 3, 30);
    default: // academic, academic-science, arts
      return isWeekend ? (4 + gaussianBump(hour, 13, 3, 14)) : (5 + gaussianBump(hour, 11, 3, 74));
  }
}

function hashStr(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (Math.imul(31, h) + str.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

function busynessFor(building, date) {
  if (!isOpenNow(building, date)) return null;
  const hour = date.getHours() + date.getMinutes() / 60;
  const day = date.getDay();
  const isWeekend = day === 0 || day === 6;
  let val = baseCurve(building.category, hour, isWeekend);

  // deterministic per-building personality offset
  const seed = hashStr(building.id);
  const offset = ((seed % 21) - 10); // -10..10
  val += offset;

  // slow "live" Jitter
  const t = Date.now() / 60000;
  val += Math.sin(t / 2.3 + (seed % 100)) * 5;

  return Math.max(5, Math.min(98, Math.round(val)));
}

function hourlySeries(building, date) {
  const day = date.getDay();
  const isWeekend = day === 0 || day === 6;
  const win = scheduleWindow(building.schedule, date);
  const points = [];
  for (let h = 6; h <= 22; h++) {
    let open = true;
    if (win === "24h") open = true;
    else if (win === "event" || win === null) open = false;
    else open = h >= win[0] && h < win[1];
    
    if (!open) { 
      points.push(null); 
      continue; 
    }
    const seed = hashStr(building.id + "-" + h);
    let val = baseCurve(building.category, h, isWeekend) + ((seed % 17) - 8);
    points.push(Math.max(5, Math.min(98, Math.round(val))));
  }
  return points;
}

// Application State
const state = {
  buildings: [],
  userLocation: null,
  starredIds: [],
  activeView: 'home',
  activeBuildingId: null,
  currentDate: new Date(),
  selectedCalendarDay: new Date().getDate()
};

// Initialize building dataset using the global BUILDINGS loaded from data.js
function initBuildings() {
  // Load stars from localStorage
  const storedStars = localStorage.getItem('umass_starred_buildings');
  state.starredIds = storedStars ? JSON.parse(storedStars) : [];

  state.buildings = BUILDINGS.map(b => {
    // Generate clean hours text
    const h = b.hours;
    let hoursText = "";
    if (h["mon-sun"]) hoursText = h["mon-sun"];
    else if (h["mon-fri"]) hoursText = h["mon-fri"] + " (M-F)";
    else if (h["mon-thu"]) hoursText = h["mon-thu"] + " (M-Th)";
    else {
      const keys = Object.keys(h).filter(k => k !== "note");
      if (keys.length > 0) hoursText = h[keys[0]];
      else hoursText = "Hours Vary";
    }

    const win = scheduleWindow(b.schedule, state.currentDate);
    let openHour = 8;
    let closeHour = 20;
    if (win === "24h") {
      openHour = 0;
      closeHour = 24;
    } else if (Array.isArray(win)) {
      openHour = win[0];
      closeHour = win[1];
    }

    const initialBusyness = busynessFor(b, state.currentDate) || 0;

    return {
      id: b.id,
      name: b.name.toUpperCase(),
      category: b.category,
      icon: b.icon,
      lat: b.lat,
      lng: b.lng,
      hoursText: hoursText,
      schedule: b.schedule,
      openHour: openHour,
      closeHour: closeHour,
      busyness: initialBusyness,
      starred: state.starredIds.includes(b.id),
      distance: null,
      votes: { empty: 0, moderate: 0, busy: 0 }
    };
  });
}

// Geolocation distance formula (Haversine in km, converted to meters/miles for UI)
function calculateDistance(lat1, lon1, lat2, lon2) {
  const R = 6371; // Earth radius in km
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = 
    Math.sin(dLat/2) * Math.sin(dLat/2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * 
    Math.sin(dLon/2) * Math.sin(dLon/2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
  return R * c; // distance in km
}

// Format distance value for user display
function formatDistance(distanceKm) {
  if (distanceKm === null || distanceKm === undefined) return '';
  const distanceMeters = distanceKm * 1000;
  if (distanceMeters < 500) {
    return `${Math.round(distanceMeters)} meters away`;
  } else {
    // Convert to miles for standard US measurements
    const miles = distanceKm * 0.621371;
    return `${miles.toFixed(2)} miles away`;
  }
}

// Sort buildings based on proximity to user
function updateBuildingDistances() {
  if (!state.userLocation) return;
  state.buildings.forEach(b => {
    b.distance = calculateDistance(state.userLocation.lat, state.userLocation.lng, b.lat, b.lng);
  });
}

// Get crowd status text and color class based on busyness level
function getBusynessStatus(busyness, openHour, closeHour) {
  const currentHour = state.currentDate.getHours();
  const isClosed = (currentHour < openHour || currentHour >= closeHour) && openHour !== closeHour;
  
  if (isClosed) {
    return { text: 'CLOSED', class: 'low', color: 'var(--morning-blue)' };
  }
  if (busyness < 35) {
    return { text: 'NOT BUSY', class: 'low', color: '#739C3E' };
  }
  if (busyness < 70) {
    return { text: 'MODERATE', class: 'medium', color: '#D9A44E' };
  }
  return { text: 'BUSY', class: 'high', color: '#D9534F' };
}

// Toast message handler
function showToast(message) {
  const toast = document.getElementById('toast');
  toast.innerText = message;
  toast.classList.add('show');
  setTimeout(() => {
    toast.classList.remove('show');
  }, 2500);
}

// Router: Switch Views
function navigateTo(viewName, buildingId = null) {
  state.activeView = viewName;
  
  // Update nav tabs active styling
  document.querySelectorAll('.nav-tab').forEach(tab => {
    if (tab.dataset.target === viewName) {
      tab.classList.add('active');
    } else {
      tab.classList.remove('active');
    }
  });

  // Hide all views, display active
  document.querySelectorAll('.page-view').forEach(view => {
    if (view.id === `${viewName}-view`) {
      view.classList.add('active');
    } else {
      view.classList.remove('active');
    }
  });

  if (viewName === 'detail' && buildingId) {
    state.activeBuildingId = buildingId;
    renderDetailPage(buildingId);
  } else if (viewName === 'nearby') {
    renderNearbyPage();
  } else if (viewName === 'starred') {
    renderStarredPage();
  } else if (viewName === 'search') {
    renderSearchPage();
  } else if (viewName === 'home') {
    renderHomePage();
  }
  
  // Scroll to top
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// RENDER: Homepage Widgets
function renderHomePage() {
  updateWidgetTime();
  updateStarredWidgetCount();
  updateNearbyWidget();
  updateCampusSummaryWidget();
}

function updateWidgetTime() {
  const timeVal = document.getElementById('widget-time-val');
  const ampmVal = document.getElementById('widget-ampm-val');
  const dateDay = document.getElementById('widget-date-day');
  const dateMonth = document.getElementById('widget-date-month');
  const dateNum = document.getElementById('widget-date-num');
  
  if (!timeVal || !dateDay) return;
  
  const now = new Date();
  
  // Time
  let hours = now.getHours();
  const minutes = String(now.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12;
  hours = hours ? hours : 12;
  timeVal.innerText = `${hours}:${minutes}`;
  ampmVal.innerText = ampm;
  
  // Date
  const days = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
  const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  dateDay.innerText = days[now.getDay()];
  dateMonth.innerText = months[now.getMonth()];
  dateNum.innerText = now.getDate();
}

function updateStarredWidgetCount() {
  const countEl = document.getElementById('widget-starred-count');
  if (!countEl) return;
  const count = state.buildings.filter(b => b.starred).length;
  countEl.innerText = `${count} STARRED`;
}

function updateNearbyWidget() {
  const nearestEl = document.getElementById('widget-nearest-name');
  if (!nearestEl) return;
  
  let nearestBuildingName = "CAMPUS POND";
  if (state.userLocation && state.buildings.length > 0) {
    const sorted = [...state.buildings].sort((a, b) => a.distance - b.distance);
    if (sorted.length > 0 && sorted[0].distance !== null) {
      nearestBuildingName = sorted[0].name;
    }
  }
  nearestEl.innerText = nearestBuildingName;
}

function updateCampusSummaryWidget() {
  const openEl = document.getElementById('widget-open-count-text');
  if (!openEl) return;
  
  const now = new Date();
  let openCount = 0;
  state.buildings.forEach(b => {
    if (isOpenNow(b, now)) {
      openCount++;
    }
  });
  openEl.innerText = `${openCount} / ${state.buildings.length} OPEN NOW`;
}

// RENDER: Nearby Page (Sorted by Proximity)
function renderNearbyPage() {
  const container = document.getElementById('nearby-list-container');
  container.innerHTML = '';
  
  if (!state.userLocation) {
    container.innerHTML = `
      <div style="padding: 40px 20px; text-align: center; color: var(--text-light); font-weight: 500;">
        <p style="margin-bottom: 20px;">Location access is required to see buildings near you.</p>
        <button class="modal-btn primary" onclick="requestUserLocation()" style="width: auto; padding: 0 24px; display: inline-flex; align-items: center; justify-content: center; height: 40px;">
          Enable Location
        </button>
      </div>
    `;
    return;
  }
  
  // Sort by distance
  const sorted = [...state.buildings].sort((a, b) => a.distance - b.distance);
  
  sorted.forEach(b => {
    const status = getBusynessStatus(b.busyness, b.openHour, b.closeHour);
    const distanceText = formatDistance(b.distance);
    
    const row = document.createElement('div');
    row.className = 'building-row';
    
    // Calculate active progress towards 10 votes to show user feedback in tooltip
    const progressEmpty = b.votes ? b.votes.empty : 0;
    const progressMod = b.votes ? b.votes.moderate : 0;
    const progressBusy = b.votes ? b.votes.busy : 0;

    row.innerHTML = `
      <div class="building-info-left" onclick="navigateTo('detail', '${b.id}')" style="max-width: 200px;">
        <div class="status-dot ${status.class}"></div>
        <div style="min-width: 0;">
          <div class="building-name-text">${b.name}</div>
          <div class="building-distance">${distanceText}</div>
        </div>
      </div>
      <div class="action-buttons-right">
        <button class="vote-btn green" onclick="handleVote('${b.id}', 'empty', event)" title="Report Empty (${progressEmpty}/10 votes)">
          <svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4" stroke="currentColor" stroke-width="2.5" fill="none"/><path d="M6 20c0-3.3 2.7-6 6-6s6 2.7 6 6" stroke="currentColor" stroke-width="2.5" fill="none"/></svg>
        </button>
        <button class="vote-btn yellow" onclick="handleVote('${b.id}', 'moderate', event)" title="Report Somewhat Busy (${progressMod}/10 votes)">
          <svg viewBox="0 0 24 24"><circle cx="8" cy="8" r="3" stroke="currentColor" stroke-width="2" fill="none"/><path d="M3 19c0-2 1.5-3.5 3.5-3.5S10 17 10 19" stroke="currentColor" stroke-width="2" fill="none"/><circle cx="16" cy="9" r="2" stroke="currentColor" stroke-width="2" fill="none"/><path d="M13 19c0-1.5 1.2-2.5 2.5-2.5S18 17.5 18 19" stroke="currentColor" stroke-width="2" fill="none"/></svg>
        </button>
        <button class="vote-btn red" onclick="handleVote('${b.id}', 'busy', event)" title="Report Busy Busy (${progressBusy}/10 votes)">
          <svg viewBox="0 0 24 24"><circle cx="12" cy="7" r="3" stroke="currentColor" stroke-width="2" fill="none"/><path d="M6 18c0-2.5 2-4.5 4.5-4.5s4.5 2 4.5 4.5" stroke="currentColor" stroke-width="2" fill="none"/><circle cx="6" cy="9" r="2" stroke="currentColor" stroke-width="2" fill="none"/><path d="M2 19c0-1.5 1.2-2.5 2.5-2.5S7 17.5 7 19" stroke="currentColor" stroke-width="2" fill="none"/><circle cx="18" cy="9" r="2" stroke="currentColor" stroke-width="2" fill="none"/><path d="M15 19c0-1.5 1.2-2.5 2.5-2.5S20 17.5 20 19" stroke="currentColor" stroke-width="2" fill="none"/></svg>
        </button>
      </div>
    `;
    container.appendChild(row);
  });
}

// RENDER: Starred Buildings Page
function renderStarredPage() {
  const container = document.getElementById('starred-list-container');
  container.innerHTML = '';
  
  const starred = state.buildings.filter(b => b.starred);
  
  if (starred.length === 0) {
    container.innerHTML = `
      <div style="padding: 60px 20px; text-align: center; color: var(--text-light); font-weight: 500;">
        <p>No starred buildings yet.</p>
        <p style="font-size: 12px; margin-top: 8px;">Star your favorite buildings in the Search tab to view them here.</p>
      </div>
    `;
    return;
  }
  
  starred.forEach(b => {
    const status = getBusynessStatus(b.busyness, b.openHour, b.closeHour);
    
    const row = document.createElement('div');
    row.className = 'building-row';
    row.innerHTML = `
      <div class="building-info-left" onclick="navigateTo('detail', '${b.id}')">
        <div class="status-dot ${status.class}"></div>
        <div style="min-width: 0;">
          <div class="building-name-text">${b.name}</div>
          <div class="building-distance" style="font-size: 11px; opacity: 0.9;">
            ${status.text} • ${b.hoursText}
          </div>
        </div>
      </div>
      <div class="action-buttons-right">
        <button class="star-btn" onclick="toggleStar('${b.id}', event)">
          <!-- 4-point sparkle star -->
          <svg viewBox="0 0 24 24"><path d="M12 2l2.4 7.2 7.2 2.4-7.2 2.4-2.4 7.2-2.4-7.2-7.2-2.4 7.2-2.4z"/></svg>
        </button>
      </div>
    `;
    container.appendChild(row);
  });
}

// RENDER: Search & Filter Page
function renderSearchPage(filterText = '') {
  const container = document.getElementById('search-list-container');
  container.innerHTML = '';
  
  const query = filterText.toUpperCase().trim();
  const filtered = state.buildings.filter(b => b.name.includes(query));
  
  if (filtered.length === 0) {
    container.innerHTML = `
      <div style="padding: 40px 20px; text-align: center; color: var(--text-light); font-weight: 500;">
        No buildings found matching "${filterText}"
      </div>
    `;
    return;
  }
  
  filtered.forEach(b => {
    const status = getBusynessStatus(b.busyness, b.openHour, b.closeHour);
    const starColor = b.starred ? 'var(--watermelon-red)' : 'var(--border-color)';
    const distanceText = state.userLocation ? formatDistance(b.distance) : b.hoursText;
    
    const row = document.createElement('div');
    row.className = 'building-row';
    row.innerHTML = `
      <div class="building-info-left" onclick="navigateTo('detail', '${b.id}')">
        <div class="status-dot ${status.class}"></div>
        <div style="min-width: 0;">
          <div class="building-name-text">${b.name}</div>
          <div class="building-distance">${distanceText}</div>
        </div>
      </div>
      <div class="action-buttons-right">
        <button class="star-btn" onclick="toggleStar('${b.id}', event)" style="color: ${starColor};">
          <!-- 4-point sparkle star -->
          <svg viewBox="0 0 24 24"><path d="M12 2l2.4 7.2 7.2 2.4-7.2 2.4-2.4 7.2-2.4-7.2-7.2-2.4 7.2-2.4z"/></svg>
        </button>
      </div>
    `;
    container.appendChild(row);
  });
}

// RENDER: Detail Page
function renderDetailPage(id) {
  const b = state.buildings.find(b => b.id === id);
  if (!b) return;
  
  const status = getBusynessStatus(b.busyness, b.openHour, b.closeHour);
  
  // Name & Hours
  document.getElementById('detail-building-name').innerText = b.name;
  document.getElementById('detail-building-hours').innerText = b.hoursText;
  
  // Star icon color on detail page
  const starEl = document.getElementById('detail-star-svg');
  if (b.starred) {
    starEl.style.fill = 'var(--watermelon-red)';
  } else {
    starEl.style.fill = 'none';
    starEl.style.stroke = 'var(--text-dark)';
  }
  
  // Crowd Meter Color & Width
  const fillEl = document.getElementById('detail-meter-fill');
  const textEl = document.getElementById('detail-meter-text');
  
  fillEl.style.width = `${b.busyness}%`;
  fillEl.style.backgroundColor = status.color;
  textEl.innerText = `${status.text} (${b.busyness}%)`;
  
  // Setup detailed page voting row info
  const voteRowStatus = document.getElementById('detail-vote-status-dot');
  voteRowStatus.className = `status-dot ${status.class}`;
  document.getElementById('detail-vote-building-name').innerText = b.name;
  
  // Draw graph
  const canvas = document.getElementById('hourly-tracker-canvas');
  if (canvas) {
    // Set layout dimensions based on container
    const width = canvas.parentElement.clientWidth;
    canvas.width = width * window.devicePixelRatio;
    canvas.height = 180 * window.devicePixelRatio;
    canvas.style.width = `${width}px`;
    canvas.style.height = `180px`;
    
    drawHourlyTracker(canvas, b);
  }
}

// DRAW: 2D Canvas Hourly Tracker Bar Chart
function drawHourlyTracker(canvas, building) {
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  ctx.scale(dpr, dpr);
  
  const w = canvas.width / dpr;
  const h = canvas.height / dpr;
  
  ctx.clearRect(0, 0, w, h);
  
  // Fetch hourly series from Claude's curve model
  const series = hourlySeries(building, state.currentDate);
  const startHour = 6;
  const endHour = 22;
  const hours = [];
  
  for (let hr = startHour; hr <= endHour; hr++) {
    const idx = hr - startHour;
    const occupancy = series[idx];
    hours.push({
      hour: hr,
      occupancy: occupancy, // null if closed
      isClosed: occupancy === null
    });
  }
  
  // Draw bar chart layout
  const paddingX = 20;
  const paddingY = 25;
  const chartW = w - paddingX * 2;
  const chartH = h - paddingY * 2;
  const barSpacing = chartW / hours.length;
  const barW = barSpacing * 0.65;
  
  // Draw background grid lines (horizontal representing 25%, 50%, 75% occupancy)
  ctx.strokeStyle = 'rgba(230, 223, 211, 0.4)';
  ctx.lineWidth = 1;
  [25, 50, 75].forEach(level => {
    const yVal = h - paddingY - (level / 100) * chartH;
    ctx.beginPath();
    ctx.moveTo(paddingX, yVal);
    ctx.lineTo(w - paddingX, yVal);
    ctx.stroke();
  });
  
  // Draw bars
  hours.forEach((data, index) => {
    const x = paddingX + index * barSpacing + barSpacing / 2;
    
    if (data.isClosed) {
      // Draw light dashed rectangle outline for closed hours
      ctx.strokeStyle = 'rgba(44, 38, 32, 0.15)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.strokeRect(x - barW / 2, h - paddingY - chartH, barW, chartH);
      ctx.setLineDash([]);
      return;
    }
    
    // Map occupancy percentage to height
    const barHeight = (data.occupancy / 100) * chartH;
    const y = h - paddingY - barHeight;
    
    // Choose colors based on occupancy level
    let barColor = '#739C3E'; // Green
    if (data.occupancy >= 70) {
      barColor = '#D9534F'; // Red
    } else if (data.occupancy >= 35) {
      barColor = '#D9A44E'; // Yellow
    }
    
    // Draw solid vertical bar with rounded top corners
    ctx.fillStyle = barColor;
    
    const radius = Math.min(4, barHeight);
    ctx.beginPath();
    ctx.moveTo(x - barW / 2, h - paddingY);
    ctx.lineTo(x - barW / 2, y + radius);
    ctx.quadraticCurveTo(x - barW / 2, y, x - barW / 2 + radius, y);
    ctx.lineTo(x + barW / 2 - radius, y);
    ctx.quadraticCurveTo(x + barW / 2, y, x + barW / 2, y + radius);
    ctx.lineTo(x + barW / 2, h - paddingY);
    ctx.closePath();
    ctx.fill();
    
    // Draw occupancy value text right above the bar
    ctx.fillStyle = 'var(--text-dark)';
    ctx.font = '8px Outfit, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`${data.occupancy}%`, x, y - 4);
  });
  
  // Draw X axis labels (labels for every 3 hours e.g. 6AM, 9AM, 12PM, 3PM, 6PM, 9PM)
  ctx.fillStyle = 'var(--text-light)';
  ctx.font = '9px Outfit, sans-serif';
  ctx.textAlign = 'center';
  
  hours.forEach((data, index) => {
    if (data.hour % 3 === 0) {
      const x = paddingX + index * barSpacing + barSpacing / 2;
      const hourText = data.hour === 12 ? '12PM' : data.hour > 12 ? `${data.hour - 12}PM` : `${data.hour}AM`;
      ctx.fillText(hourText, x, h - 5);
    }
  });
}

// Interaction: Handle Starring / Unstarring
function toggleStar(buildingId, event) {
  if (event) event.stopPropagation();
  
  const b = state.buildings.find(b => b.id === buildingId);
  if (!b) return;
  
  b.starred = !b.starred;
  
  if (b.starred) {
    state.starredIds.push(buildingId);
    showToast(`Starred ${b.name}`);
  } else {
    state.starredIds = state.starredIds.filter(id => id !== buildingId);
    showToast(`Unstarred ${b.name}`);
  }
  
  localStorage.setItem('umass_starred_buildings', JSON.stringify(state.starredIds));
  
  // Re-render active list views to display update immediately
  if (state.activeView === 'starred') {
    renderStarredPage();
  } else if (state.activeView === 'search') {
    renderSearchPage(document.getElementById('building-search-input').value);
  } else if (state.activeView === 'detail' && state.activeBuildingId === buildingId) {
    renderDetailPage(buildingId);
  }
}

// Interaction: Crowdsourced live voting with 30-minute cooldown and 10-vote tally threshold
function handleVote(buildingId, type, event) {
  if (event) event.stopPropagation();
  
  const b = state.buildings.find(b => b.id === buildingId);
  if (!b) return;
  
  // Prevent voting on closed buildings
  const currentHour = state.currentDate.getHours();
  const isClosed = (currentHour < b.openHour || currentHour >= b.closeHour) && b.openHour !== b.closeHour;
  if (isClosed) {
    showToast("This building is currently closed");
    return;
  }
  
  // Enforce 30-minute voting cooldown per building
  const now = Date.now();
  const voteHistory = JSON.parse(localStorage.getItem('umass_vote_history') || '{}');
  const lastVote = voteHistory[buildingId];
  
  if (lastVote && (now - lastVote < 30 * 60 * 1000)) {
    const elapsed = now - lastVote;
    const remainingMins = Math.ceil((30 * 60 * 1000 - elapsed) / 60000);
    showToast(`Vote blocked. Wait ${remainingMins} min before voting again here.`);
    return;
  }
  
  if (!b.votes) {
    b.votes = { empty: 0, moderate: 0, busy: 0 };
  }
  
  // Increment vote count for selected state
  b.votes[type]++;
  
  const currentCount = b.votes[type];
  
  // Trigger rating shift only if count reaches 10
  if (currentCount >= 10) {
    if (type === 'empty') {
      b.busyness = 15;
      showToast(`Tally reached! ${b.name} rating updated to Empty (15%)`);
    } else if (type === 'moderate') {
      b.busyness = 50;
      showToast(`Tally reached! ${b.name} rating updated to Somewhat Busy (50%)`);
    } else if (type === 'busy') {
      b.busyness = 85;
      showToast(`Tally reached! ${b.name} rating updated to Busy Busy (85%)`);
    }
    
    // Log the updated status to the backend file for daily tracking logs
    logBusynessToBackend(b, type);
    
    // Reset votes
    b.votes = { empty: 0, moderate: 0, busy: 0 };
  } else {
    // Show progress toast
    const niceType = type === 'empty' ? 'Empty' : type === 'moderate' ? 'Somewhat Busy' : 'Busy Busy';
    showToast(`Vote registered for ${niceType} (${currentCount}/10 votes received)`);
  }
  
  // Save vote timestamp to local storage to start 30-min cooldown
  voteHistory[buildingId] = now;
  localStorage.setItem('umass_vote_history', JSON.stringify(voteHistory));
  
  // Reset prompted state for this building
  const promptedHistory = JSON.parse(localStorage.getItem('umass_prompted_history') || '{}');
  delete promptedHistory[buildingId];
  localStorage.setItem('umass_prompted_history', JSON.stringify(promptedHistory));

  // Refresh current view
  if (state.activeView === 'nearby') {
    renderNearbyPage();
  } else if (state.activeView === 'detail' && state.activeBuildingId === buildingId) {
    renderDetailPage(buildingId);
  }
}

// Send busyness change events to backend server logging file
function logBusynessToBackend(building, reportedStatus) {
  const payload = {
    building_id: building.id,
    building_name: building.name,
    reported_status: reportedStatus,
    busyness_percentage: building.busyness,
    reporter_email: localStorage.getItem('umass_user_email') || 'unknown@umass.edu'
  };
  
  fetch('/api/log_busyness', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  })
  .then(res => {
    if (!res.ok) console.warn("Failed to write log row to backend");
  })
  .catch(err => {
    console.error("Failed to connect to logging server:", err);
  });
}

// Prompt user to update their report after 30 minutes
function showRevoteModal(building) {
  if (document.getElementById('revote-modal')) return;
  
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay active';
  overlay.id = 'revote-modal';
  
  const status = getBusynessStatus(building.busyness, building.openHour, building.closeHour);
  
  overlay.innerHTML = `
    <div class="modal-card">
      <div class="modal-icon">
        <svg viewBox="0 0 24 24" style="width:60px; height:60px; fill:var(--watermelon-red)">
          <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/>
        </svg>
      </div>
      <h2 class="modal-title">Update Your Report</h2>
      <p class="modal-body" style="font-size:14px; line-height:1.5;">
        It has been 30 minutes since you reported the busyness for <strong>${building.name}</strong>.
        <br><br>
        Can you help update the campus tracker? Is this building currently empty, somewhat busy, or busy busy?
      </p>
      <div style="display:flex; flex-direction:column; gap:10px;">
        <button class="modal-btn primary" id="revote-empty-btn" style="background-color:#739C3E; border-color:#739C3E; color:white;">Empty</button>
        <button class="modal-btn primary" id="revote-moderate-btn" style="background-color:#D9A44E; border-color:#D9A44E; color:white;">Somewhat Busy</button>
        <button class="modal-btn primary" id="revote-busy-btn" style="background-color:#D9534F; border-color:#D9534F; color:white;">Busy Busy</button>
        <button class="modal-btn secondary" id="revote-close-btn" style="margin-top:10px;">Dismiss</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);
  
  document.getElementById('revote-empty-btn').onclick = () => {
    bypassCooldownAndVote(building.id, 'empty');
    overlay.remove();
  };
  document.getElementById('revote-moderate-btn').onclick = () => {
    bypassCooldownAndVote(building.id, 'moderate');
    overlay.remove();
  };
  document.getElementById('revote-busy-btn').onclick = () => {
    bypassCooldownAndVote(building.id, 'busy');
    overlay.remove();
  };
  document.getElementById('revote-close-btn').onclick = () => {
    overlay.remove();
  };
}

function bypassCooldownAndVote(buildingId, type) {
  // Clear cooldown entry temporarily to let the vote go through
  const voteHistory = JSON.parse(localStorage.getItem('umass_vote_history') || '{}');
  delete voteHistory[buildingId];
  localStorage.setItem('umass_vote_history', JSON.stringify(voteHistory));
  
  handleVote(buildingId, type);
}

function checkPendingRevotePrompts() {
  const now = Date.now();
  const voteHistory = JSON.parse(localStorage.getItem('umass_vote_history') || '{}');
  const promptedHistory = JSON.parse(localStorage.getItem('umass_prompted_history') || '{}');
  
  for (const buildingId in voteHistory) {
    const lastVote = voteHistory[buildingId];
    if (now - lastVote >= 30 * 60 * 1000 && !promptedHistory[buildingId]) {
      const b = state.buildings.find(x => x.id === buildingId);
      if (b) {
        showRevoteModal(b);
        promptedHistory[buildingId] = true;
        localStorage.setItem('umass_prompted_history', JSON.stringify(promptedHistory));
        break; // prompt one modal at a time
      }
    }
  }
}

// Geolocation Prompt & Permission Logic
function showLocationPermissionModal() {
  const hasPrompted = localStorage.getItem('umass_location_prompted');
  if (!hasPrompted) {
    const modal = document.getElementById('location-modal');
    modal.classList.add('active');
  } else {
    // attempt quiet fetch
    attemptQuietLocationFetch();
  }
}

function closeLocationModal() {
  const modal = document.getElementById('location-modal');
  modal.classList.remove('active');
  localStorage.setItem('umass_location_prompted', 'true');
}

function requestUserLocation() {
  closeLocationModal();
  if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(
      (position) => {
        state.userLocation = {
          lat: position.coords.latitude,
          lng: position.coords.longitude
        };
        updateBuildingDistances();
        showToast("Location updated successfully!");
        
        // Refresh active views
        if (state.activeView === 'nearby') navigateTo('nearby');
        if (state.activeView === 'search') renderSearchPage(document.getElementById('building-search-input').value);
      },
      (error) => {
        console.warn("Location permission denied or unavailable:", error);
        showToast("Using default campus center coordinates");
        // Fallback: Use campus pond coordinates
        state.userLocation = CAMPUS_POND_COORDS;
        updateBuildingDistances();
        if (state.activeView === 'nearby') navigateTo('nearby');
      },
      { enableHighAccuracy: true, timeout: 6000, maximumAge: 10000 }
    );
  } else {
    showToast("Geolocation not supported by browser");
  }
}

function attemptQuietLocationFetch() {
  if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(
      (position) => {
        state.userLocation = {
          lat: position.coords.latitude,
          lng: position.coords.longitude
        };
        updateBuildingDistances();
        if (state.activeView === 'nearby') renderNearbyPage();
      },
      () => {
        // quiet fallback
        state.userLocation = CAMPUS_POND_COORDS;
        updateBuildingDistances();
        if (state.activeView === 'nearby') renderNearbyPage();
      }
    );
  }
}

// UMass Login & Authentication lifecycle
function checkLoginState() {
  const email = localStorage.getItem('umass_user_email');
  const loginContainer = document.getElementById('login-container');
  
  if (email) {
    state.userEmail = email;
    loginContainer.style.opacity = '0';
    setTimeout(() => {
      loginContainer.style.display = 'none';
    }, 400);
    
    // Update email text on profile screen
    const profileEmailText = document.getElementById('profile-email-text');
    if (profileEmailText) {
      profileEmailText.innerText = email;
    }
  } else {
    state.userEmail = null;
    loginContainer.style.display = 'flex';
    setTimeout(() => {
      loginContainer.style.opacity = '1';
    }, 10);
  }
}

function handleLoginSubmit() {
  const emailInput = document.getElementById('login-email');
  const errorLabel = document.getElementById('login-email-error');
  const email = emailInput.value.trim().toLowerCase();
  
  if (!email.endsWith('@umass.edu')) {
    errorLabel.style.display = 'block';
    emailInput.style.borderColor = 'var(--watermelon-red)';
    return;
  }
  
  errorLabel.style.display = 'none';
  emailInput.style.borderColor = 'var(--border-color)';
  
  // Set session
  localStorage.setItem('umass_user_email', email);
  checkLoginState();
  showToast("Logged in successfully!");
}

function handleSignOut() {
  localStorage.removeItem('umass_user_email');
  
  // Clear inputs
  document.getElementById('login-email').value = '';
  document.getElementById('login-password').value = '';
  document.getElementById('login-email-error').style.display = 'none';
  document.getElementById('login-email').style.borderColor = 'var(--border-color)';
  
  checkLoginState();
  showToast("Logged out successfully");
}

// Live crowdsourcing background updater (simulates real time traffic changes)
function startLiveAvailabilitySimulation() {
  setInterval(() => {
    // Choose 5 random buildings to fluctuate slightly
    for (let i = 0; i < 5; i++) {
      const idx = Math.floor(Math.random() * state.buildings.length);
      const b = state.buildings[idx];
      
      const currentHour = state.currentDate.getHours();
      const isClosed = (currentHour < b.openHour || currentHour >= b.closeHour) && b.openHour !== b.closeHour;
      
      if (!isClosed) {
        // Change busyness by a small random offset (+/- 2%)
        const delta = Math.floor(Math.random() * 5) - 2;
        b.busyness = Math.max(5, Math.min(95, b.busyness + delta));
      }
    }
    
    // Live update UI elements in the active view
    if (state.activeView === 'nearby') {
      renderNearbyPage();
    } else if (state.activeView === 'starred') {
      renderStarredPage();
    } else if (state.activeView === 'search') {
      renderSearchPage(document.getElementById('building-search-input').value);
    } else if (state.activeView === 'detail' && state.activeBuildingId) {
      renderDetailPage(state.activeBuildingId);
    }
  }, 5000); // run every 5 seconds
}

// Event Bindings on Load
window.addEventListener('DOMContentLoaded', () => {
  initBuildings();
  checkLoginState();
  
  // Login Form Binding
  const loginForm = document.getElementById('login-form');
  if (loginForm) {
    loginForm.addEventListener('submit', (e) => {
      e.preventDefault();
      handleLoginSubmit();
    });
  }
  
  // Profile Sign Out Binding
  const signoutBtn = document.getElementById('profile-signout-btn');
  if (signoutBtn) {
    signoutBtn.addEventListener('click', () => {
      handleSignOut();
    });
  }
  
  // Default render home
  navigateTo('home');
  
  // Set up tab clicking
  document.querySelectorAll('.nav-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      navigateTo(tab.dataset.target);
    });
  });
  
  // Setup Search Input event
  const searchInput = document.getElementById('building-search-input');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      renderSearchPage(e.target.value);
    });
  }
  
  // Detail page star toggle button click
  const detailStarBtn = document.getElementById('detail-star-toggle');
  if (detailStarBtn) {
    detailStarBtn.addEventListener('click', () => {
      if (state.activeBuildingId) {
        toggleStar(state.activeBuildingId);
      }
    });
  }
  
  // Detail page vote clicks (Green, Yellow, Red buttons)
  const detailGreenBtn = document.getElementById('detail-vote-green');
  if (detailGreenBtn) {
    detailGreenBtn.addEventListener('click', () => {
      if (state.activeBuildingId) {
        handleVote(state.activeBuildingId, 'empty');
      }
    });
  }
  
  const detailYellowBtn = document.getElementById('detail-vote-yellow');
  if (detailYellowBtn) {
    detailYellowBtn.addEventListener('click', () => {
      if (state.activeBuildingId) {
        handleVote(state.activeBuildingId, 'moderate');
      }
    });
  }
  
  const detailRedBtn = document.getElementById('detail-vote-red');
  if (detailRedBtn) {
    detailRedBtn.addEventListener('click', () => {
      if (state.activeBuildingId) {
        handleVote(state.activeBuildingId, 'busy');
      }
    });
  }
  
  // Prompt location permissions
  showLocationPermissionModal();
  
  // Start simulation loops
  startLiveAvailabilitySimulation();

  // Check for pending revote prompts every 10 seconds
  setInterval(checkPendingRevotePrompts, 10000);

  // Update homepage date & time widget every second
  setInterval(updateWidgetTime, 1000);
  
  // Bind dynamic resize of canvas chart
  window.addEventListener('resize', () => {
    if (state.activeView === 'detail' && state.activeBuildingId) {
      renderDetailPage(state.activeBuildingId);
    }
  });
});
