(() => {
  'use strict';

  // =========================================================================
  // CONSTANTS & SERIES THEME PALETTE
  // =========================================================================
  const DB_NAME = 'TomicaVaultLocalDB';
  const DB_VERSION = 1;
  const STORE_NAME = 'cars';
  const SETTINGS_KEY = 'tomica_vault_settings_v1';

  const SERIES_GROUPS = [
    { key: 'ALL', label: '全部收藏', color: '#14161A', bg: 'linear-gradient(135deg, #272B33, #14161A)' },
    { key: '標準版 (紅白盒)', label: '標準版 (紅白盒)', color: '#E60012', bg: 'linear-gradient(135deg, #E60012 0%, #B8000E 65%, #8F000B 100%)' },
    { key: '長盒版 (Long Type)', label: '長盒版 (Long Type)', color: '#0284C7', bg: 'linear-gradient(135deg, #0284C7 0%, #0369A1 100%)' },
    { key: '初回特別仕様', label: '初回特別仕様', color: '#D97706', bg: 'linear-gradient(135deg, #F59E0B 0%, #B45309 100%)' },
    { key: 'Tomica Premium', label: 'Tomica Premium', color: '#18181B', bg: 'linear-gradient(135deg, #27272A 0%, #09090B 100%)' },
    { key: 'Dream Tomica 聯乘系列', label: 'Dream Tomica 聯乘', color: '#7C3AED', bg: 'linear-gradient(135deg, #7C3AED 0%, #5B21B6 100%)' },
    { key: 'Disney / Pixar Motors', label: 'Disney / Pixar', color: '#2563EB', bg: 'linear-gradient(135deg, #2563EB 0%, #1D4ED8 100%)' },
    { key: '限定 / 特注 / 紀念版', label: '限定 / 特注 / 紀念', color: '#0F766E', bg: 'linear-gradient(135deg, #0D9488 0%, #115E59 100%)' },
    { key: '香港限定系列', label: '香港限定', color: '#BE123C', bg: 'linear-gradient(135deg, #E11D48 0%, #9F1239 100%)' },
    { key: '麥當勞開心樂園餐聯乘', label: '麥當勞聯乘', color: '#CA8A04', bg: 'linear-gradient(135deg, #EAB308 0%, #A16207 100%)' },
    { key: '套裝 / 場景 / 其他', label: '套裝 / 場景', color: '#475569', bg: 'linear-gradient(135deg, #64748B 0%, #334155 100%)' }
  ];

  const GROUP_MAP = Object.fromEntries(SERIES_GROUPS.map(g => [g.key, g]));

  const KNOWN_BRANDS = [
    'TOYOTA', 'NISSAN', 'HONDA', 'LAMBORGHINI', 'FERRARI', 'MCLAREN', 'BUGATTI',
    'SUBARU', 'MAZDA', 'SUZUKI', 'MITSUBISHI', 'DAIHATSU', 'ISUZU', 'HINO',
    'MERCEDES-BENZ', 'MERCEDES-AMG', 'MERCEDES', 'BMW', 'PORSCHE', 'ASTON MARTIN',
    'CHEVROLET', 'JEEP', 'HUMMER', 'VOLVO', 'FIAT', 'MITSUOKA', 'UD TRUCKS',
    'KOMATSU', 'HITACHI', 'KOBELCO', 'MORITA', 'YANMAR', 'DISNEY', 'PIXAR',
    'SANRIO', 'CHIIKAWA', 'GUNDAM', 'MARVEL', 'PEANUTS', 'SNOOPY', 'MARIO',
    'THOMAS', 'ULTRAMAN', 'CARS', 'GHIBLI', 'KMB', 'HONG KONG', 'AEON'
  ];

  // =========================================================================
  // APP STATE
  // =========================================================================
  const state = {
    cars: [],
    filters: {
      search: '',
      group: 'ALL',
      subSeries: '',
      year: '',
      photo: 'all',
      sort: 'id-asc',
      view: 'grid'
    },
    audit: {
      exactGroups: [],
      similarGroups: [],
      exactIdSet: new Set(),
      activeTab: 'exact'
    },
    scanner: {
      photoDataUrl: null,
      rawFile: null,
      recognizing: false
    },
    quickPhotoTargetId: null,
    cloudConnected: false,
    settings: {
      provider: 'local', // 'local' | 'gemini' | 'openai'
      apiKey: ''
    }
  };

  // =========================================================================
  // UNIFIED REPOSITORY LAYER (SUPABASE CLOUD + STORAGE / LOCAL FALLBACK)
  // =========================================================================
  const SB = window.TomicaSupabase;

  function setDbStatusBadge(mode, text) {
    const pill = document.getElementById('dbStatusBadge');
    const label = document.getElementById('dbStatusText');
    if (!pill || !label) return;
    pill.className = `db-status-pill db-status-${mode}`;
    label.textContent = text;
  }

  async function persistPhotoIfCloud(dataUrl, prefix = 'box') {
    if (!dataUrl) return null;
    if (state.cloudConnected && SB && dataUrl.startsWith('data:')) {
      return await SB.uploadPhoto(dataUrl, prefix);
    }
    return dataUrl;
  }

  async function repoInsertCar(carDraft) {
    if (state.cloudConnected && SB) {
      const uploadedPhoto = await persistPhotoIfCloud(carDraft.photo, carDraft.number || 'car');
      return await SB.insertCar({ ...carDraft, photo: uploadedPhoto });
    }
    const nextId = state.cars.reduce((max, c) => Math.max(max, c.id), 0) + 1;
    const newCar = { ...carDraft, id: nextId, createdAt: new Date().toISOString() };
    await dbPutCar(newCar);
    return newCar;
  }

  async function repoUpdateCar(car, previousPhoto = null) {
    if (state.cloudConnected && SB) {
      const updatedPhoto = await persistPhotoIfCloud(car.photo, `id${car.id}`);
      const saved = await SB.updateCar(car.id, { ...car, photo: updatedPhoto });
      if (previousPhoto && previousPhoto !== updatedPhoto) {
        SB.deletePhotoByUrl(previousPhoto).catch(() => {});
      }
      return saved;
    }
    await dbPutCar(car);
    return car;
  }

  async function repoDeleteCar(car) {
    if (state.cloudConnected && SB) {
      await SB.deleteCar(car.id, car.photo);
      return;
    }
    await dbDeleteCar(car.id);
  }

  async function connectAndLoadData() {
    if (SB) {
      const cfg = await SB.initConfig();
      if (SB.isConfigured()) {
        setDbStatusBadge('local', '正在連線 Supabase...');
        try {
          const remoteCars = await SB.listCars();
          state.cloudConnected = true;
          state.cars = remoteCars;
          const srcLabel = cfg.source === 'env' ? '.env' : '本機設定';
          setDbStatusBadge('cloud', `Supabase 已連線 (${srcLabel})`);
          return;
        } catch (err) {
          state.cloudConnected = false;
          setDbStatusBadge('error', 'Supabase 連線失敗 · 已切換本機');
          showToast(err.message || '無法連線 Supabase，暫以本機資料顯示', 'danger');
        }
      }
    }

    state.cloudConnected = false;
    setDbStatusBadge('local', '本機模式（填入 .env 即連 Supabase）');
    const saved = await dbGetAllCars();
    if (saved && saved.length > 0) {
      state.cars = saved;
    } else {
      const initial = await loadInitialJsonData();
      state.cars = initial;
      if (initial.length > 0) await dbSaveAllCars(initial);
    }
  }

  // =========================================================================
  // INDEXEDDB LOCAL STORAGE (NO EXTERNAL DATABASE)
  // =========================================================================
  function openDB() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) {
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function dbGetAllCars() {
    try {
      const db = await openDB();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
    } catch {
      const raw = localStorage.getItem('tomica_vault_fallback_cars');
      return raw ? JSON.parse(raw) : [];
    }
  }

  async function dbSaveAllCars(cars) {
    try {
      const db = await openDB();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.clear();
        for (const car of cars) store.put(car);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      try {
        localStorage.setItem('tomica_vault_fallback_cars', JSON.stringify(cars));
      } catch (err) {
        showToast('本機儲存空間不足，建議匯出 JSON 備份', 'warn');
      }
    }
  }

  async function dbPutCar(car) {
    try {
      const db = await openDB();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(car);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      await dbSaveAllCars(state.cars);
    }
  }

  async function dbDeleteCar(id) {
    try {
      const db = await openDB();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      await dbSaveAllCars(state.cars);
    }
  }

  async function loadInitialJsonData() {
    try {
      const resp = await fetch('./tomica-data.json', { cache: 'no-cache' });
      if (resp.ok) {
        const json = await resp.json();
        if (Array.isArray(json) && json.length > 0) return json;
      }
    } catch {
      // Fallback when opened via file:// protocol
    }
    return Array.isArray(window.INITIAL_TOMICA_DATA)
      ? JSON.parse(JSON.stringify(window.INITIAL_TOMICA_DATA))
      : [];
  }

  function loadSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
      state.settings.provider = saved.provider || 'local';
      state.settings.apiKey = saved.apiKey || '';
    } catch {
      state.settings = { provider: 'local', apiKey: '' };
    }
    updateEngineBadge();
  }

  function saveSettings() {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
    updateEngineBadge();
  }

  function updateEngineBadge() {
    const badge = document.getElementById('engineBadge');
    if (!badge) return;
    if (state.settings.provider === 'gemini' && state.settings.apiKey) {
      badge.textContent = 'Google Gemini Vision AI（已啟用）';
    } else if (state.settings.provider === 'openai' && state.settings.apiKey) {
      badge.textContent = 'OpenAI Vision AI（已啟用）';
    } else {
      badge.textContent = '免 API 本地 OCR + TOMICA 車盒分析';
    }
  }

  // =========================================================================
  // SERIES CLASSIFICATION & NORMALIZATION HELPERS
  // =========================================================================
  function classifySeriesGroup(series, number, name) {
    const s = (series || '').trim();
    const n = (number || '').trim();
    const nm = (name || '').trim();

    if (/Hong Kong|KMB|香港/i.test(s) || /HONG KONG|香港小巴|香港的士|九巴/i.test(nm)) return '香港限定系列';
    if (s.includes('麥當勞') || /McDonald/i.test(nm)) return '麥當勞開心樂園餐聯乘';
    if (s === '初回特別仕様' || nm.includes('初回特別仕様')) return '初回特別仕様';
    if (/Tomica Premium/i.test(s) || /Tomica Premium/i.test(nm)) return 'Tomica Premium';
    if (/Disney|Pixar|Cars Tomica/i.test(s)) return 'Disney / Pixar Motors';
    if (/Dream Tomica|Marvel|Ghibli|Kimetsu|Ultraman|Tunes|Pro Baseball/i.test(s)) return 'Dream Tomica 聯乘系列';
    if (/Gift Set|Advent Calendar|Playset|Townplayset|Shop Set|Carry|Corobee/i.test(s)) return '套裝 / 場景 / 其他';
    if (!s || s === '標準版' || s === 'Standard') {
      const m = n.match(/^No\.?\s*(\d+)$/i);
      if (m) {
        const num = parseInt(m[1], 10);
        if (num >= 121 && num <= 150) return '長盒版 (Long Type)';
      }
      return '標準版 (紅白盒)';
    }
    if (/Long Type/i.test(s)) return '長盒版 (Long Type)';
    return '限定 / 特注 / 紀念版';
  }

  function normalizeNumber(num) {
    const s = (num || '').trim().toUpperCase();
    if (!s) return '';
    const m = s.match(/^NO\.?\s*0*(\d+)$/i);
    if (m) return `NO.${parseInt(m[1], 10)}`;
    return s.replace(/\s+/g, ' ');
  }

  function extractNumericOrder(num) {
    const m = (num || '').match(/(\d+)/);
    return m ? parseInt(m[1], 10) : 99999;
  }

  function normalizeNameForCompare(name) {
    return (name || '')
      .toLowerCase()
      .replace(/（/g, '(')
      .replace(/）/g, ')')
      .replace(/[-_\/:·・]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function stripParentheses(name) {
    return (name || '')
      .replace(/\([^)]*\)/g, ' ')
      .replace(/（[^）]*）/g, ' ')
      .replace(/[-_\/:·・]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function splitDisplayName(fullName) {
    const str = (fullName || '').trim();
    const m = str.match(/^(.+?)\s*[\(（](.+?)[\)）]\s*$/);
    if (m) return { primary: m[1].trim(), secondary: m[2].trim() };
    return { primary: str, secondary: '' };
  }

  function tokenize(str) {
    const clean = stripParentheses(str).replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9faf]+/g, ' ').trim();
    if (!clean) return [];
    const stop = new Set(['tomica', 'dream', 'disney', 'motors', 'sp', 'no', 'the', 'and', 'car', 'edition', 'special']);
    return clean.split(/\s+/).filter(t => t.length >= 2 && !stop.has(t));
  }

  function diceSimilarity(a, b) {
    const ta = new Set(tokenize(a));
    const tb = new Set(tokenize(b));
    if (ta.size === 0 || tb.size === 0) return 0;
    let overlap = 0;
    for (const t of ta) if (tb.has(t)) overlap++;
    return (2 * overlap) / (ta.size + tb.size);
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // =========================================================================
  // DUPLICATE DETECTION ENGINE
  // =========================================================================
  function evaluateCandidateDuplicates(candidate, excludeId = null) {
    const candNameNorm = normalizeNameForCompare(candidate.name);
    const candBase = stripParentheses(candidate.name);
    const candNum = normalizeNumber(candidate.number);
    const candSeries = (candidate.series || '').trim().toLowerCase();
    const candGroup = candidate.seriesGroup || classifySeriesGroup(candidate.series, candidate.number, candidate.name);
    const candYear = candidate.year ? String(candidate.year) : '';

    if (!candNameNorm && !candNum) return { level: 'idle', matches: [] };

    const matches = [];
    for (const car of state.cars) {
      if (excludeId !== null && car.id === excludeId) continue;

      const carNameNorm = normalizeNameForCompare(car.name);
      const carBase = stripParentheses(car.name);
      const carNum = normalizeNumber(car.number);
      const carSeries = (car.series || '').trim().toLowerCase();
      const carYear = car.year ? String(car.year) : '';

      let score = 0;
      const reasons = [];

      const exactName = candNameNorm && candNameNorm === carNameNorm;
      const sameBase = candBase && candBase.length >= 4 && candBase === carBase;
      const sameNum = candNum && candNum === carNum && !['SP', '特注品', 'GIFT SET', 'TPU', 'PLAYSET', 'DVC', 'NPB', 'HK SPECIAL'].includes(candNum);
      const sameSeries = candSeries && carSeries && candSeries === carSeries;
      const sameGroup = candGroup === car.seriesGroup;
      const sim = candNameNorm ? diceSimilarity(candidate.name, car.name) : 0;

      if (exactName && (sameNum || !candNum || !carNum) && (sameSeries || sameGroup)) {
        score = 100;
        reasons.push('名稱、編號與系列完全相同');
      } else if (sameBase && sameNum && (sameSeries || sameGroup)) {
        score = 96;
        reasons.push('車款與編號完全相同');
      } else if (exactName && !sameSeries) {
        score = 84;
        reasons.push('相同車款（不同系列／聯乘版本）');
      } else if (sameBase && (!candYear || !carYear || candYear === carYear) && sameGroup) {
        score = 88;
        reasons.push('同系列相同車款');
      } else if (sameNum && sameSeries && sim >= 0.45) {
        score = 92;
        reasons.push('同系列相同編號及高度相似名稱');
      } else if (sameNum && sameGroup && (!candNameNorm || sim >= 0.35)) {
        score = candNameNorm ? 80 : 86;
        reasons.push(`同系列已有相同編號 (${car.number})`);
      } else if (sim >= 0.72) {
        score = Math.round(sim * 95);
        reasons.push(`車名相似度 ${Math.round(sim * 100)}%`);
      } else if (sameBase) {
        score = 72;
        reasons.push('同款不同年份／版本');
      }

      if (score >= 68) {
        matches.push({ car, score, reason: reasons.join(' · ') });
      }
    }

    matches.sort((a, b) => b.score - a.score);
    const top = matches.slice(0, 5);
    if (top.length === 0) return { level: 'ok', matches: [] };
    if (top[0].score >= 90) return { level: 'danger', matches: top };
    return { level: 'warn', matches: top };
  }

  function runFullDuplicateAudit() {
    const exactMap = new Map();
    const similarPairs = [];
    const exactIdSet = new Set();

    // 1. Exact duplicate grouping (normalized name + normalized number + seriesGroup)
    for (const car of state.cars) {
      const key = [
        stripParentheses(car.name) || normalizeNameForCompare(car.name),
        normalizeNumber(car.number),
        (car.seriesGroup || '').toLowerCase()
      ].join('||');
      if (!exactMap.has(key)) exactMap.set(key, []);
      exactMap.get(key).push(car);
    }

    const exactGroups = [];
    for (const [, list] of exactMap.entries()) {
      if (list.length > 1) {
        exactGroups.push({
          title: splitDisplayName(list[0].name).primary,
          reason: `完全相同車款與編號 (${list[0].number || '無編號'} · ${list[0].series})`,
          items: list
        });
        list.forEach(c => exactIdSet.add(c.id));
      }
    }

    // 2. Cross-series / variant / same-base-name grouping
    const baseMap = new Map();
    for (const car of state.cars) {
      const base = stripParentheses(car.name);
      if (!base || base.length < 5) continue;
      if (!baseMap.has(base)) baseMap.set(base, []);
      baseMap.get(base).push(car);
    }

    for (const [, list] of baseMap.entries()) {
      if (list.length > 1) {
        // Skip if all items are already covered in a single exact group
        const uniqueExactKeys = new Set(list.map(c => `${normalizeNumber(c.number)}||${c.seriesGroup}`));
        if (uniqueExactKeys.size > 1) {
          similarPairs.push({
            title: splitDisplayName(list[0].name).primary,
            reason: '同款車仔出現於不同系列、編號或年份（例如標準版 vs 麥當勞聯乘 / 不同世代）',
            items: list
          });
        }
      }
    }

    state.audit.exactGroups = exactGroups;
    state.audit.similarGroups = similarPairs;
    state.audit.exactIdSet = exactIdSet;

    // Update header & KPI badges
    const dupCount = exactGroups.length;
    const headerBadge = document.getElementById('dupHeaderBadge');
    const statDupEl = document.getElementById('statDuplicates');
    const statDupCard = document.getElementById('statDupCard');

    if (statDupEl) statDupEl.textContent = String(dupCount);
    if (headerBadge) {
      headerBadge.textContent = String(dupCount);
      headerBadge.classList.toggle('hidden', dupCount === 0);
    }
    if (statDupCard) {
      statDupCard.classList.toggle('has-dups', dupCount > 0);
    }
  }

  // =========================================================================
  // RENDERING: STATS, FILTERS, GRID & LIST
  // =========================================================================
  function renderAll() {
    runFullDuplicateAudit();
    renderStats();
    renderSeriesGroupPills();
    renderFilterDropdowns();
    renderCollection();
  }

  function renderStats() {
    const total = state.cars.length;
    const groups = new Set(state.cars.map(c => c.seriesGroup)).size;
    const subSeries = new Set(state.cars.map(c => c.series).filter(Boolean)).size;
    const withPhoto = state.cars.filter(c => Boolean(c.photo)).length;

    document.getElementById('statTotal').textContent = String(total);
    document.getElementById('statGroups').textContent = String(groups);
    document.getElementById('statSubSeries').textContent = String(subSeries);
    document.getElementById('statPhotos').textContent = String(withPhoto);
  }

  function renderSeriesGroupPills() {
    const bar = document.getElementById('seriesGroupBar');
    const counts = { ALL: state.cars.length };
    for (const c of state.cars) {
      counts[c.seriesGroup] = (counts[c.seriesGroup] || 0) + 1;
    }

    bar.innerHTML = SERIES_GROUPS.map(g => {
      const count = counts[g.key] || 0;
      if (g.key !== 'ALL' && count === 0) return '';
      const active = state.filters.group === g.key ? 'active' : '';
      return `
        <button type="button" class="series-pill ${active}" data-group="${escapeHtml(g.key)}" role="tab" aria-selected="${active ? 'true' : 'false'}">
          <span class="pill-dot" style="background:${g.color}"></span>
          <span>${escapeHtml(g.label)}</span>
          <span class="pill-count">${count}</span>
        </button>
      `;
    }).join('');
  }

  function renderFilterDropdowns() {
    const subSelect = document.getElementById('filterSubSeries');
    const yearSelect = document.getElementById('filterYear');
    const datalist = document.getElementById('seriesDatalist');

    // Scoped sub-series based on current group
    const scopedCars = state.filters.group === 'ALL'
      ? state.cars
      : state.cars.filter(c => c.seriesGroup === state.filters.group);

    const subCounts = new Map();
    for (const c of scopedCars) {
      if (!c.series) continue;
      subCounts.set(c.series, (subCounts.get(c.series) || 0) + 1);
    }

    const sortedSubs = [...subCounts.entries()].sort((a, b) => b[1] - a[1]);
    const currentSub = state.filters.subSeries;
    subSelect.innerHTML = `<option value="">全部細分系列 (${sortedSubs.length})</option>` +
      sortedSubs.map(([s, cnt]) => `<option value="${escapeHtml(s)}" ${s === currentSub ? 'selected' : ''}>${escapeHtml(s)} (${cnt})</option>`).join('');

    // All years
    const years = [...new Set(state.cars.map(c => c.year).filter(Boolean))].sort((a, b) => b - a);
    const currentYear = state.filters.year;
    yearSelect.innerHTML = `<option value="">全部年份</option>` +
      years.map(y => `<option value="${y}" ${String(y) === currentYear ? 'selected' : ''}>${y} 年</option>`).join('');

    // Datalist for forms
    const allSubs = [...new Set(state.cars.map(c => c.series).filter(Boolean))].sort();
    datalist.innerHTML = allSubs.map(s => `<option value="${escapeHtml(s)}"></option>`).join('');
  }

  function getFilteredCars() {
    const q = state.filters.search.trim().toLowerCase();
    const qCompact = q.replace(/[\s\-_.]/g, '');

    let list = state.cars.filter(car => {
      if (state.filters.group !== 'ALL' && car.seriesGroup !== state.filters.group) return false;
      if (state.filters.subSeries && car.series !== state.filters.subSeries) return false;
      if (state.filters.year && String(car.year) !== state.filters.year) return false;
      if (state.filters.photo === 'with' && !car.photo) return false;
      if (state.filters.photo === 'without' && car.photo) return false;
      if (state.filters.photo === 'duplicates' && !state.audit.exactIdSet.has(car.id)) return false;

      if (q) {
        const hay = `${car.name} ${car.number} ${car.series} ${car.seriesGroup} ${car.year || ''} ${car.notes || ''} #${car.id}`.toLowerCase();
        const hayCompact = hay.replace(/[\s\-_.]/g, '');
        if (!hay.includes(q) && !hayCompact.includes(qCompact)) return false;
      }
      return true;
    });

    switch (state.filters.sort) {
      case 'id-desc': list.sort((a, b) => b.id - a.id); break;
      case 'year-desc': list.sort((a, b) => (b.year || 0) - (a.year || 0) || a.id - b.id); break;
      case 'year-asc': list.sort((a, b) => (a.year || 9999) - (b.year || 9999) || a.id - b.id); break;
      case 'number-asc': list.sort((a, b) => extractNumericOrder(a.number) - extractNumericOrder(b.number) || a.id - b.id); break;
      case 'name-asc': list.sort((a, b) => a.name.localeCompare(b.name)); break;
      default: list.sort((a, b) => a.id - b.id);
    }
    return list;
  }

  function buildBoxPlaceholderHtml(car) {
    const theme = GROUP_MAP[car.seriesGroup] || GROUP_MAP['標準版 (紅白盒)'];
    return `
      <div class="box-placeholder" style="background:${theme.bg}; color:#FFFFFF;">
        <div class="box-ph-top">
          <span class="box-ph-logo">TOMICA</span>
        </div>
        <svg class="box-ph-car-svg" viewBox="0 0 80 40" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M12 24L20 11C21.5 8.8 24 7.5 26.8 7.5H50.5C53.5 7.5 56.2 9 57.8 11.4L65 22L72 24.5C73.8 25.1 75 26.8 75 28.7V31H6V27.5C6 25.6 7.5 24 9.5 24H12Z" fill="white" fill-opacity="0.92"/>
          <path d="M24 12.5H49L54.5 21H18.5L24 12.5Z" fill="${theme.color}" fill-opacity="0.72"/>
          <circle cx="21" cy="31" r="6" fill="#14161A" stroke="white" stroke-width="2.2"/>
          <circle cx="59" cy="31" r="6" fill="#14161A" stroke="white" stroke-width="2.2"/>
        </svg>
        <div class="box-ph-bottom">
          <span class="box-ph-series-label">${escapeHtml(car.series || car.seriesGroup)}</span>
        </div>
      </div>
    `;
  }

  function renderCollection() {
    const container = document.getElementById('collectionContainer');
    const emptyState = document.getElementById('emptyState');
    const countText = document.getElementById('resultsCountText');
    const resetBtn = document.getElementById('btnResetFilters');

    const filtered = getFilteredCars();
    const hasFilters = Boolean(
      state.filters.search ||
      state.filters.group !== 'ALL' ||
      state.filters.subSeries ||
      state.filters.year ||
      state.filters.photo !== 'all'
    );

    countText.textContent = hasFilters
      ? `搵到 ${filtered.length} 架符合條件（總共 ${state.cars.length} 架）`
      : `顯示全部 ${filtered.length} 架 TOMICA 收藏`;
    resetBtn.classList.toggle('hidden', !hasFilters);

    if (filtered.length === 0) {
      container.innerHTML = '';
      container.className = '';
      emptyState.classList.remove('hidden');
      return;
    }

    emptyState.classList.add('hidden');

    if (state.filters.view === 'grid') {
      container.className = 'collection-grid';
      container.innerHTML = filtered.map(car => {
        const { primary, secondary } = splitDisplayName(car.name);
        const theme = GROUP_MAP[car.seriesGroup] || GROUP_MAP['標準版 (紅白盒)'];
        const isDup = state.audit.exactIdSet.has(car.id);
        const visual = car.photo
          ? `<img src="${car.photo}" alt="${escapeHtml(primary)}" loading="lazy" />`
          : buildBoxPlaceholderHtml(car);

        return `
          <article class="car-card ${isDup ? 'is-duplicate' : ''}" data-car-id="${car.id}">
            <div class="card-visual">
              ${visual}
              ${car.number ? `<span class="card-num-badge">${escapeHtml(car.number)}</span>` : ''}
              ${isDup ? `<span class="card-dup-badge">重複紀錄</span>` : ''}
              <button type="button" class="btn-quick-photo" data-quick-photo="${car.id}" title="為此車仔補上或更換相片">
                📷 ${car.photo ? '換相' : '補相'}
              </button>
            </div>
            <div class="card-body">
              <h3 class="card-title" title="${escapeHtml(car.name)}">${escapeHtml(primary)}</h3>
              ${secondary ? `<p class="card-subtitle" title="${escapeHtml(secondary)}">${escapeHtml(secondary)}</p>` : ''}
              <div class="card-footer">
                <span class="series-tag" title="${escapeHtml(car.series)}">
                  <span class="series-tag-dot" style="background:${theme.color}"></span>
                  ${escapeHtml(car.series || car.seriesGroup)}
                </span>
                <div class="card-meta-right">
                  ${car.year ? `<span>${car.year}</span>` : ''}
                  <span>#${car.id}</span>
                </div>
              </div>
            </div>
          </article>
        `;
      }).join('');
    } else {
      container.className = 'collection-list';
      container.innerHTML = `
        <table class="car-table">
          <thead>
            <tr>
              <th>ID</th>
              <th>相片</th>
              <th>編號</th>
              <th>車仔名稱</th>
              <th>系列分類</th>
              <th>年份</th>
              <th>狀態</th>
            </tr>
          </thead>
          <tbody>
            ${filtered.map(car => {
              const { primary, secondary } = splitDisplayName(car.name);
              const theme = GROUP_MAP[car.seriesGroup] || GROUP_MAP['標準版 (紅白盒)'];
              const isDup = state.audit.exactIdSet.has(car.id);
              return `
                <tr class="${isDup ? 'is-duplicate' : ''}" data-car-id="${car.id}">
                  <td class="table-mono">#${car.id}</td>
                  <td>
                    <div class="table-thumb" style="background:${theme.color}">
                      ${car.photo ? `<img src="${car.photo}" alt="" loading="lazy" />` : 'BOX'}
                    </div>
                  </td>
                  <td class="table-mono">${escapeHtml(car.number || '—')}</td>
                  <td>
                    <strong>${escapeHtml(primary)}</strong>
                    ${secondary ? `<div style="font-size:0.75rem;color:var(--ink-muted)">${escapeHtml(secondary)}</div>` : ''}
                  </td>
                  <td>
                    <span class="series-tag">
                      <span class="series-tag-dot" style="background:${theme.color}"></span>
                      ${escapeHtml(car.series || car.seriesGroup)}
                    </span>
                  </td>
                  <td class="table-mono">${car.year || '—'}</td>
                  <td>
                    ${isDup ? `<span class="badge-pill badge-danger">重複</span>` : `<span style="color:var(--ok);font-size:0.78rem;font-weight:600">正常</span>`}
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      `;
    }
  }

  // =========================================================================
  // IMAGE COMPRESSION & BOX VISUAL COLOR ANALYZER
  // =========================================================================
  function compressImageDataUrl(source, maxDim = 920, quality = 0.84) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          const scale = maxDim / Math.max(width, height);
          width = Math.round(width * scale);
          height = Math.round(height * scale);
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = reject;
      if (source instanceof Blob || source instanceof File) {
        const reader = new FileReader();
        reader.onload = () => { img.src = reader.result; };
        reader.onerror = reject;
        reader.readAsDataURL(source);
      } else {
        img.src = source;
      }
    });
  }

  function analyzeBoxColors(dataUrl) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const size = 96;
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, size, size);
        const { data } = ctx.getImageData(0, 0, size, size);

        let red = 0, white = 0, black = 0, gold = 0, blue = 0, purple = 0, total = 0;
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i], g = data[i + 1], b = data[i + 2];
          total++;
          if (r > 165 && g < 75 && b < 75) red++;
          else if (r > 215 && g > 215 && b > 215) white++;
          else if (r < 48 && g < 48 && b < 54) black++;
          else if (r > 180 && g > 135 && b < 85) gold++;
          else if (b > 140 && r < 95) blue++;
          else if (r > 110 && b > 140 && g < 95) purple++;
        }

        const ratios = {
          red: red / total,
          white: white / total,
          black: black / total,
          gold: gold / total,
          blue: blue / total,
          purple: purple / total
        };

        let hintSeries = '標準版';
        let hintGroup = '標準版 (紅白盒)';
        let colorSummary = '紅白經典盒面色調';

        if (ratios.black > 0.36) {
          hintSeries = 'Tomica Premium';
          hintGroup = 'Tomica Premium';
          colorSummary = '黑色高階盒面（疑似 Tomica Premium）';
        } else if (ratios.purple > 0.16) {
          hintSeries = 'Dream Tomica';
          hintGroup = 'Dream Tomica 聯乘系列';
          colorSummary = '紫色／聯乘主題色調（疑似 Dream Tomica）';
        } else if (ratios.blue > 0.28 && ratios.red < 0.08) {
          hintSeries = 'Disney Motors';
          hintGroup = 'Disney / Pixar Motors';
          colorSummary = '藍白色主題盒面';
        } else if (ratios.red > 0.12 && ratios.gold > 0.08) {
          hintSeries = '初回特別仕様';
          hintGroup = '初回特別仕様';
          colorSummary = '紅白盒配金／黃色徽章色調（疑似初回特別仕様）';
        }

        resolve({ ratios, hintSeries, hintGroup, colorSummary });
      };
      img.onerror = () => resolve({
        ratios: {},
        hintSeries: '標準版',
        hintGroup: '標準版 (紅白盒)',
        colorSummary: '未能分析色調'
      });
      img.src = dataUrl;
    });
  }

  // =========================================================================
  // BOX PHOTO RECOGNITION ENGINE (GEMINI / OPENAI / LOCAL TESSERACT OCR)
  // =========================================================================
  let tesseractLoadPromise = null;
  function loadTesseract() {
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
    if (!tesseractLoadPromise) {
      tesseractLoadPromise = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
        script.onload = () => resolve(window.Tesseract);
        script.onerror = () => reject(new Error('無法載入本地 OCR 模組（可能離線）'));
        document.head.appendChild(script);
      });
    }
    return tesseractLoadPromise;
  }

  function parseTomicaText(rawText, colorInfo) {
    const text = (rawText || '').replace(/\r/g, '\n');
    const upper = text.toUpperCase();

    // 1. Extract model number
    let number = '';
    const numPatterns = [
      /\b(AEON\s*NO\.?\s*\d{1,3})\b/i,
      /\b(DM-\d{1,3})\b/i,
      /\b(AO-\d{1,3})\b/i,
      /\b(TS-\d{1,3})\b/i,
      /\b(RD-\d{1,3})\b/i,
      /\b(C-\d{1,3})\b/i,
      /\b(UTC-\d{1,3})\b/i,
      /\bNO\.?\s*0?(\d{1,3})\b/i
    ];
    for (const pat of numPatterns) {
      const m = text.match(pat);
      if (m) {
        if (/^NO/i.test(m[0])) number = `No.${parseInt(m[1], 10)}`;
        else number = m[1].toUpperCase().replace(/\s+/g, ' ');
        break;
      }
    }

    // 2. Extract copyright / release year
    let year = '';
    const yearMatches = text.match(/\b(199\d|20[0-2]\d)\b/g);
    if (yearMatches && yearMatches.length > 0) {
      year = String(Math.max(...yearMatches.map(y => parseInt(y, 10))));
    }

    // 3. Detect Series from keywords + box colors
    let series = colorInfo.hintSeries || '標準版';
    if (/PREMIUM\s+UNLIMITED/i.test(text)) series = 'Tomica Premium Unlimited';
    else if (/PREMIUM/i.test(text)) series = 'Tomica Premium';
    else if (/初回特別|FIRST\s*SPECIAL|SHOKAI/i.test(text)) series = '初回特別仕様';
    else if (/DREAM\s*TOMICA/i.test(text)) series = /\bSP\b/.test(upper) ? 'Dream Tomica SP' : 'Dream Tomica';
    else if (/DISNEY\s*PIXAR/i.test(text)) series = 'Disney Pixar Motors';
    else if (/DISNEY\s*MOTORS/i.test(text)) series = 'Disney Motors';
    else if (/AEON/i.test(text)) series = 'AEON限定';
    else if (/TOMICA\s*SHOP|トミカショップ/i.test(text)) series = 'トミカショップ';
    else if (/EVENT\s*MODEL|イベントモデル/i.test(text)) series = 'トミカイベントモデル';
    else if (/HONG\s*KONG|香港|KMB/i.test(text)) series = /KMB|九巴/i.test(text) ? 'Tomica KMB Exclusive' : 'Tomica Hong Kong Exclusive';
    else if (/ASIA\s*ORIGINAL|AO-\d/i.test(text)) series = 'Asia Original';
    else if (number && /^No\.(\d+)$/.test(number)) {
      const n = parseInt(number.slice(3), 10);
      if (n >= 121 && n <= 150) series = 'Tomica Long Type';
    }

    // 4. Extract Car Model Name
    const lines = text
      .split('\n')
      .map(l => l.replace(/[|_~`^*=<>]+/g, ' ').replace(/\s+/g, ' ').trim())
      .filter(l => l.length >= 3);

    const noiseRegex = /^(TOMICA|TAKARA\s*TOMY|TOMY|NO\.?\s*\d+|MADE\s*IN|VIETNAM|CHINA|SCALE|1\/\d+|AGE|3\+|WARNING|CAUTION|ST\d*|20\d{2})$/i;
    const candidateLines = lines.filter(l => !noiseRegex.test(l) && !/^(TOMICA|TAKARA)/i.test(l));

    let bestName = '';
    // Prefer lines containing known car brands
    const brandLines = candidateLines.filter(l => KNOWN_BRANDS.some(b => l.toUpperCase().includes(b)));
    if (brandLines.length > 0) {
      bestName = brandLines.slice(0, 2).join(' ').replace(/\s+/g, ' ').trim();
    } else if (candidateLines.length > 0) {
      bestName = candidateLines.sort((a, b) => b.length - a.length)[0];
    }

    // 5. Cross-check against existing collection if OCR got number or partial brand
    let matchedExisting = null;
    if (number) {
      const normNum = normalizeNumber(number);
      const numHits = state.cars.filter(c => normalizeNumber(c.number) === normNum);
      if (numHits.length > 0 && bestName) {
        const bestHit = numHits
          .map(c => ({ c, s: diceSimilarity(bestName, c.name) }))
          .sort((a, b) => b.s - a.s)[0];
        if (bestHit && bestHit.s >= 0.45) {
          matchedExisting = bestHit.c;
          bestName = bestHit.c.name;
          if (!year && bestHit.c.year) year = String(bestHit.c.year);
          if (bestHit.c.series) series = bestHit.c.series;
        }
      }
    }

    const seriesGroup = classifySeriesGroup(series, number, bestName);
    let confidence = 45;
    if (bestName) confidence += 25;
    if (number) confidence += 20;
    if (matchedExisting) confidence = 94;
    else if (brandLines.length > 0 && number) confidence = 88;

    return {
      name: bestName,
      number,
      series,
      seriesGroup,
      year,
      confidence,
      reason: matchedExisting
        ? `本地 OCR 識別成功並比對到現有收藏型號（${colorInfo.colorSummary}）`
        : `本地 OCR + 車盒分析完成（${colorInfo.colorSummary}）`
    };
  }

  async function recognizeWithGemini(dataUrl, apiKey) {
    const base64 = dataUrl.split(',')[1];
    const prompt = `你係一位專業 TOMICA 車仔收藏專家。請仔細觀察呢張 TOMICA 車盒相片，並只回傳純 JSON（唔好加 markdown code fence）：
{
  "name": "英文車款全名 (日文或中文名，如有)",
  "number": "車盒編號，例如 No.57、No.100、AEON No.64、SP、DM-03，無就留空字串",
  "series": "細分系列，例如 標準版、初回特別仕様、Tomica Premium、Tomica Premium Unlimited、Dream Tomica、Dream Tomica SP、Disney Motors、AEON限定、Tomica Long Type、Tomica Hong Kong Exclusive",
  "year": 2024,
  "confidence": 95,
  "reason": "簡短廣東話識別說明（例如：見到紅白盒左上角 No.57 同 McLaren 720S 字樣）"
}
如果睇唔清年份，year 填 null。`;

    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{
          parts: [
            { text: prompt },
            { inline_data: { mime_type: 'image/jpeg', data: base64 } }
          ]
        }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0.1 }
      })
    });

    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(`Gemini API 錯誤 (${resp.status}): ${errText.slice(0, 120)}`);
    }
    const json = await resp.json();
    const raw = json?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    const parsed = JSON.parse(raw.replace(/```json|```/g, '').trim());
    parsed.seriesGroup = classifySeriesGroup(parsed.series, parsed.number, parsed.name);
    return { parsed, rawText: raw };
  }

  async function recognizeWithOpenAI(dataUrl, apiKey) {
    const prompt = `你是 TOMICA 模型車專家。請識別這張 TOMICA 車盒相片，只輸出純 JSON：
{"name":"英文車名 (日文/中文名)","number":"例如 No.57","series":"例如 標準版 / 初回特別仕様 / Tomica Premium / Dream Tomica","year":2024,"confidence":95,"reason":"簡短識別說明"}`;

    const resp = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        temperature: 0.1,
        response_format: { type: 'json_object' },
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            { type: 'image_url', image_url: { url: dataUrl } }
          ]
        }]
      })
    });

    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(`OpenAI API 錯誤 (${resp.status}): ${errText.slice(0, 120)}`);
    }
    const json = await resp.json();
    const raw = json?.choices?.[0]?.message?.content || '{}';
    const parsed = JSON.parse(raw);
    parsed.seriesGroup = classifySeriesGroup(parsed.series, parsed.number, parsed.name);
    return { parsed, rawText: raw };
  }

  async function runPhotoRecognition(dataUrl) {
    if (!dataUrl || state.scanner.recognizing) return;
    state.scanner.recognizing = true;

    const statusBox = document.getElementById('recogStatusBox');
    const statusTitle = document.getElementById('recogStatusTitle');
    const statusDetail = document.getElementById('recogStatusDetail');
    const confBadge = document.getElementById('recogConfidence');
    const progTrack = document.getElementById('recogProgressTrack');
    const progBar = document.getElementById('recogProgressBar');
    const rawDetails = document.getElementById('recogRawDetails');
    const rawPre = document.getElementById('recogRawText');

    statusBox.classList.remove('hidden');
    confBadge.classList.add('hidden');
    rawDetails.classList.add('hidden');
    progTrack.classList.remove('hidden');
    progBar.style.width = '18%';

    try {
      const colorInfo = await analyzeBoxColors(dataUrl);
      let result = null;
      let debugText = '';

      if (state.settings.provider === 'gemini' && state.settings.apiKey) {
        statusTitle.textContent = '🤖 正在使用 Gemini Vision AI 識別車盒...';
        statusDetail.textContent = '讀取車盒編號、車款名稱、系列標誌與發行年份中...';
        progBar.style.width = '55%';
        const out = await recognizeWithGemini(dataUrl, state.settings.apiKey);
        result = out.parsed;
        debugText = `Engine: Gemini Vision\nColor Analysis: ${colorInfo.colorSummary}\n\n${out.rawText}`;
      } else if (state.settings.provider === 'openai' && state.settings.apiKey) {
        statusTitle.textContent = '🤖 正在使用 OpenAI Vision AI 識別車盒...';
        statusDetail.textContent = '讀取車盒編號、車款名稱、系列標誌與發行年份中...';
        progBar.style.width = '55%';
        const out = await recognizeWithOpenAI(dataUrl, state.settings.apiKey);
        result = out.parsed;
        debugText = `Engine: OpenAI Vision\nColor Analysis: ${colorInfo.colorSummary}\n\n${out.rawText}`;
      } else {
        statusTitle.textContent = '🔍 正在執行本地 OCR 與車盒色調分析...';
        statusDetail.textContent = `已偵測盒面色調：${colorInfo.colorSummary}，正在載入光學文字識別...`;
        progBar.style.width = '30%';

        let ocrText = '';
        try {
          const Tesseract = await loadTesseract();
          const workerRes = await Tesseract.recognize(dataUrl, 'eng', {
            logger: (m) => {
              if (m.status === 'recognizing text' && typeof m.progress === 'number') {
                progBar.style.width = `${Math.round(35 + m.progress * 60)}%`;
              }
            }
          });
          ocrText = workerRes?.data?.text || '';
        } catch (ocrErr) {
          ocrText = '';
          statusDetail.textContent = `本地 OCR 無法連線載入，已改用車盒色調分析（${colorInfo.colorSummary}），請手動補充車名或設定 AI API Key。`;
        }

        result = parseTomicaText(ocrText, colorInfo);
        debugText = `Engine: Local OCR + Box Color Analyzer\nColor: ${colorInfo.colorSummary}\n--- OCR Raw Text ---\n${ocrText || '(無偵測文字)'}`;
      }

      progBar.style.width = '100%';
      setTimeout(() => progTrack.classList.add('hidden'), 300);

      // Populate form fields
      if (result.name) document.getElementById('inputCarName').value = result.name;
      if (result.number) document.getElementById('inputCarNumber').value = result.number;
      if (result.year) document.getElementById('inputCarYear').value = result.year;
      if (result.series) document.getElementById('inputCarSeries').value = result.series;
      if (result.seriesGroup) document.getElementById('inputCarGroup').value = result.seriesGroup;

      statusTitle.textContent = result.name || result.number
        ? '✅ 車盒識別完成！請核對右側資料與防重複結果'
        : '⚠️ 已讀取車盒外觀，請手動補充車仔名稱';
      statusDetail.textContent = result.reason || '';

      if (result.confidence) {
        confBadge.textContent = `信心度 ${result.confidence}%`;
        confBadge.className = `badge-pill ${result.confidence >= 80 ? 'badge-ok' : 'badge-warn'}`;
        confBadge.classList.remove('hidden');
      }

      rawPre.textContent = debugText;
      rawDetails.classList.remove('hidden');

      // Immediately trigger real-time duplicate guard!
      updateLiveDuplicateGuard();
    } catch (err) {
      progTrack.classList.add('hidden');
      statusTitle.textContent = '❌ 識別失敗';
      statusDetail.textContent = err.message || '請檢查相片或 API Key 設定，或手動輸入資料。';
    } finally {
      state.scanner.recognizing = false;
    }
  }

  // Generate synthetic TOMICA box image for instant demo testing
  function generateDemoBoxImage({ number, name, subText, year, boxColor = '#E60012', seriesText = 'TOMICA' }) {
    const canvas = document.createElement('canvas');
    canvas.width = 760;
    canvas.height = 420;
    const ctx = canvas.getContext('2d');

    // Crisp white Tomica box background
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, 760, 420);

    // Classic Tomica Red header bar
    ctx.fillStyle = boxColor;
    ctx.fillRect(0, 0, 760, 108);

    // Red bottom stripe
    ctx.fillStyle = boxColor;
    ctx.fillRect(0, 366, 760, 54);

    // Number badge box
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(28, 22, 168, 64);
    ctx.fillStyle = boxColor;
    ctx.font = 'bold 40px Arial, sans-serif';
    ctx.fillText(number, 42, 68);

    // TOMICA brand title
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 46px Arial, sans-serif';
    ctx.fillText(seriesText, 224, 70);

    // Car name in big clean OCR-friendly lettering
    ctx.fillStyle = '#14161A';
    ctx.font = 'bold 42px Arial, sans-serif';
    ctx.fillText(name, 36, 190);

    ctx.fillStyle = '#4B5262';
    ctx.font = '600 28px Arial, sans-serif';
    ctx.fillText(subText, 36, 240);

    // Stylized silhouette illustration
    ctx.fillStyle = boxColor;
    ctx.beginPath();
    ctx.roundRect(450, 260, 260, 58, 16);
    ctx.fill();
    ctx.fillStyle = '#14161A';
    ctx.beginPath();
    ctx.arc(510, 322, 24, 0, Math.PI * 2);
    ctx.arc(655, 322, 24, 0, Math.PI * 2);
    ctx.fill();

    // Footer copyright year
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 24px Arial, sans-serif';
    ctx.fillText(`TAKARA TOMY  ${year}`, 36, 401);

    return canvas.toDataURL('image/jpeg', 0.92);
  }

  // =========================================================================
  // LIVE DUPLICATE GUARD & AUDIT MODAL RENDERING
  // =========================================================================
  function updateLiveDuplicateGuard() {
    const candidate = {
      name: document.getElementById('inputCarName').value.trim(),
      number: document.getElementById('inputCarNumber').value.trim(),
      series: document.getElementById('inputCarSeries').value.trim(),
      seriesGroup: document.getElementById('inputCarGroup').value,
      year: document.getElementById('inputCarYear').value.trim()
    };

    const banner = document.getElementById('liveDupBanner');
    const icon = document.getElementById('liveDupIcon');
    const title = document.getElementById('liveDupTitle');
    const desc = document.getElementById('liveDupDesc');
    const matchBox = document.getElementById('liveDupMatches');
    const submitBtn = document.getElementById('btnSubmitNewCar');

    const res = evaluateCandidateDuplicates(candidate);
    banner.className = `dup-guard dup-guard-${res.level}`;

    if (res.level === 'idle') {
      icon.textContent = '🛡️';
      title.textContent = '即時防重複檢查就緒';
      desc.textContent = '上傳車盒相片或輸入車名／編號後，系統會即時同現有收藏庫比對。';
      matchBox.classList.add('hidden');
      matchBox.innerHTML = '';
      submitBtn.querySelector('span').textContent = '確認加入收藏庫';
      return;
    }

    if (res.level === 'ok') {
      icon.textContent = '✅';
      title.textContent = '未發現重複，可安心收藏！';
      desc.textContent = `已比對現有 ${state.cars.length} 架車仔，收藏庫暫未收錄此型號。`;
      matchBox.classList.add('hidden');
      matchBox.innerHTML = '';
      submitBtn.querySelector('span').textContent = '確認加入收藏庫';
      return;
    }

    if (res.level === 'danger') {
      icon.textContent = '🚨';
      title.textContent = '警告：收藏庫已有相同車仔！';
      desc.textContent = '為免重複購買或重複入庫，請先核對以下現有收藏紀錄：';
      submitBtn.querySelector('span').textContent = '依然加入（多收一架）';
    } else {
      icon.textContent = '⚠️';
      title.textContent = '發現同款異色或相似車款';
      desc.textContent = '收藏庫有以下相似車仔，請確認是否為不同系列或特別版：';
      submitBtn.querySelector('span').textContent = '確認無誤並加入收藏庫';
    }

    matchBox.classList.remove('hidden');
    matchBox.innerHTML = res.matches.map(m => `
      <div class="dup-match-item">
        <div>
          <strong>#${m.car.id} · ${escapeHtml(splitDisplayName(m.car.name).primary)}</strong>
          <div class="dup-match-meta">${escapeHtml(m.car.number || '無編號')} · ${escapeHtml(m.car.series)} · ${m.car.year || '—'} · ${escapeHtml(m.reason)}</div>
        </div>
        <span class="badge-pill ${m.score >= 90 ? 'badge-danger' : 'badge-warn'}">${m.score}%</span>
      </div>
    `).join('');
  }

  function renderAuditModal() {
    runFullDuplicateAudit();
    document.getElementById('exactDupCount').textContent = String(state.audit.exactGroups.length);
    document.getElementById('similarDupCount').textContent = String(state.audit.similarGroups.length);

    document.querySelectorAll('.audit-tab').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.auditTab === state.audit.activeTab);
    });

    const container = document.getElementById('auditListContainer');
    const groups = state.audit.activeTab === 'exact'
      ? state.audit.exactGroups
      : state.audit.similarGroups;

    if (groups.length === 0) {
      container.innerHTML = `
        <div class="empty-state" style="padding:36px 20px;">
          <div class="empty-icon">🎉</div>
          <h3>${state.audit.activeTab === 'exact' ? '太好喇！目前無任何完全重複紀錄' : '目前無發現跨系列／同款疑似重複'}</h3>
          <p>你嘅 TOMICA 收藏庫乾淨整齊！</p>
        </div>
      `;
      return;
    }

    container.innerHTML = groups.map((g, idx) => `
      <div class="audit-group-card">
        <div class="audit-group-header">
          <div>
            <div class="audit-group-title">${escapeHtml(g.title)}（共 ${g.items.length} 架）</div>
            <div class="audit-group-reason">${escapeHtml(g.reason)}</div>
          </div>
          ${state.audit.activeTab === 'exact' ? `
            <button type="button" class="btn btn-danger-outline btn-xs" data-dedupe-group="${idx}">
              保留第一架，刪除其餘 ${g.items.length - 1} 架
            </button>
          ` : ''}
        </div>
        <div class="audit-items">
          ${g.items.map(car => `
            <div class="audit-item-row">
              <div class="audit-item-info">
                <div class="audit-item-name">#${car.id} · ${escapeHtml(car.name)}</div>
                <div class="audit-item-meta">${escapeHtml(car.number || '無編號')} | ${escapeHtml(car.series)} | ${car.year || '年份不詳'} ${car.photo ? '| 📷 有相片' : ''}</div>
              </div>
              <div class="btn-group">
                <button type="button" class="btn btn-outline btn-xs" data-audit-edit="${car.id}">查看</button>
                <button type="button" class="btn btn-danger-outline btn-xs" data-audit-delete="${car.id}">刪除</button>
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    `).join('');
  }

  function renderQuickDupSearch(query) {
    const box = document.getElementById('quickDupResult');
    const q = query.trim().toLowerCase();
    if (!q) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }
    const qCompact = q.replace(/[\s\-_.]/g, '');
    const hits = state.cars.filter(c => {
      const hay = `${c.name} ${c.number} ${c.series} ${c.year || ''}`.toLowerCase();
      return hay.includes(q) || hay.replace(/[\s\-_.]/g, '').includes(qCompact);
    });

    box.classList.remove('hidden');
    if (hits.length === 0) {
      box.innerHTML = `
        <div class="dup-guard dup-guard-ok" style="margin:0;">
          <div class="dup-guard-header">
            <span class="dup-guard-icon">✅</span>
            <div>
              <strong>收藏庫未搵到「${escapeHtml(query)}」</strong>
              <p>似乎未買過呢架，可以安心入手！</p>
            </div>
          </div>
        </div>
      `;
    } else {
      box.innerHTML = `
        <div class="dup-guard dup-guard-danger" style="margin:0;">
          <div class="dup-guard-header">
            <span class="dup-guard-icon">🚨</span>
            <div>
              <strong>已經有 ${hits.length} 架相關車仔喺收藏庫！</strong>
              <p>買之前記得核對清楚編號同系列：</p>
            </div>
          </div>
          <div class="dup-match-list">
            ${hits.slice(0, 6).map(c => `
              <div class="dup-match-item">
                <div>
                  <strong>#${c.id} · ${escapeHtml(splitDisplayName(c.name).primary)}</strong>
                  <div class="dup-match-meta">${escapeHtml(c.number || '無編號')} · ${escapeHtml(c.series)} · ${c.year || '—'}</div>
                </div>
                <button type="button" class="btn btn-outline btn-xs" data-audit-edit="${c.id}">查看</button>
              </div>
            `).join('')}
          </div>
        </div>
      `;
    }
  }

  // =========================================================================
  // MODAL HELPERS & CAR DETAIL
  // =========================================================================
  function openModal(id) {
    document.getElementById(id).classList.remove('hidden');
    document.body.style.overflow = 'hidden';
  }

  function closeModal(id) {
    document.getElementById(id).classList.add('hidden');
    const anyOpen = [...document.querySelectorAll('.modal-backdrop')].some(el => !el.classList.contains('hidden'));
    if (!anyOpen) document.body.style.overflow = '';
  }

  function resetAddCarModal() {
    document.getElementById('addCarForm').reset();
    document.getElementById('inputCarSeries').value = '標準版';
    state.scanner.photoDataUrl = null;
    state.scanner.rawFile = null;
    document.getElementById('photoPreviewWrap').classList.add('hidden');
    document.getElementById('dropZonePlaceholder').classList.remove('hidden');
    document.getElementById('recogStatusBox').classList.add('hidden');
    updateLiveDuplicateGuard();
  }

  function openCarDetailModal(carId) {
    const car = state.cars.find(c => c.id === carId);
    if (!car) return;

    document.getElementById('editCarId').value = car.id;
    document.getElementById('detailSubtitle').textContent = `ID #${car.id} · ${car.seriesGroup}`;
    document.getElementById('editCarName').value = car.name;
    document.getElementById('editCarNumber').value = car.number || '';
    document.getElementById('editCarYear').value = car.year || '';
    document.getElementById('editCarGroup').value = car.seriesGroup || '標準版 (紅白盒)';
    document.getElementById('editCarSeries').value = car.series || '';
    document.getElementById('editCarNotes').value = car.notes || '';

    const frame = document.getElementById('detailPhotoFrame');
    const removeBtn = document.getElementById('btnDetailRemovePhoto');
    if (car.photo) {
      frame.innerHTML = `<img src="${car.photo}" alt="${escapeHtml(car.name)}" />`;
      removeBtn.classList.remove('hidden');
    } else {
      frame.innerHTML = buildBoxPlaceholderHtml(car);
      removeBtn.classList.add('hidden');
    }

    const dupNotice = document.getElementById('detailDupNotice');
    const dupCheck = evaluateCandidateDuplicates(car, car.id);
    if (dupCheck.matches.length > 0 && dupCheck.matches[0].score >= 85) {
      dupNotice.classList.remove('hidden');
      dupNotice.innerHTML = `⚠️ <strong>重複提醒：</strong>收藏庫仲有相似或相同車仔：` +
        dupCheck.matches.slice(0, 3).map(m => `<strong>#${m.car.id} (${escapeHtml(m.car.number || '無編號')} · ${escapeHtml(m.car.series)})</strong>`).join('、');
    } else {
      dupNotice.classList.add('hidden');
    }

    openModal('modalCarDetail');
  }

  // =========================================================================
  // CSV & JSON IMPORT / EXPORT
  // =========================================================================
  function parseCsvRows(text) {
    const rows = [];
    let cur = '';
    let row = [];
    let inQuotes = false;
    const clean = text.replace(/^\uFEFF/, '');
    for (let i = 0; i < clean.length; i++) {
      const ch = clean[i];
      if (inQuotes) {
        if (ch === '"' && clean[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') inQuotes = false;
        else cur += ch;
      } else {
        if (ch === '"') inQuotes = true;
        else if (ch === ',') { row.push(cur); cur = ''; }
        else if (ch === '\n' || ch === '\r') {
          if (ch === '\r' && clean[i + 1] === '\n') i++;
          row.push(cur);
          if (row.some(cell => cell.trim() !== '')) rows.push(row);
          row = [];
          cur = '';
        } else cur += ch;
      }
    }
    row.push(cur);
    if (row.some(cell => cell.trim() !== '')) rows.push(row);
    return rows;
  }

  function exportCsv() {
    const esc = (v) => {
      const s = String(v ?? '');
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const header = ['ID', '相片', '車仔名稱', '編號', '系列', '發行年份', '備註'];
    const lines = [header.join(',')];
    for (const c of state.cars) {
      lines.push([
        c.id,
        c.photo ? '(已儲存在本機資料庫)' : '',
        esc(c.name),
        esc(c.number),
        esc(c.series),
        c.year || '',
        esc(c.notes || '')
      ].join(','));
    }
    downloadFile('\uFEFF' + lines.join('\r\n'), `TOMICA_車仔收藏庫_${state.cars.length}架.csv`, 'text/csv;charset=utf-8');
    showToast(`已匯出 ${state.cars.length} 架車仔 CSV 總表`, 'ok');
  }

  function exportJson() {
    const json = JSON.stringify(state.cars, null, 2);
    downloadFile(json, `tomica-collection-backup-${state.cars.length}.json`, 'application/json;charset=utf-8');
    showToast(`已匯出本機 JSON 備份（含相片，共 ${state.cars.length} 架）`, 'ok');
  }

  function downloadFile(content, filename, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // =========================================================================
  // TOAST NOTIFICATIONS
  // =========================================================================
  function showToast(message, type = 'default') {
    const container = document.getElementById('toastContainer');
    const el = document.createElement('div');
    el.className = `toast ${type !== 'default' ? 'toast-' + type : ''}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(8px)';
      el.style.transition = 'all 0.2s ease';
      setTimeout(() => el.remove(), 220);
    }, 2800);
  }

  // =========================================================================
  // EVENT WIRING
  // =========================================================================
  async function handleBoxFileSelected(file) {
    if (!file) return;
    try {
      const dataUrl = await compressImageDataUrl(file, 960, 0.85);
      state.scanner.photoDataUrl = dataUrl;
      state.scanner.rawFile = file;
      document.getElementById('boxPreviewImg').src = dataUrl;
      document.getElementById('dropZonePlaceholder').classList.add('hidden');
      document.getElementById('photoPreviewWrap').classList.remove('hidden');
      await runPhotoRecognition(dataUrl);
    } catch {
      showToast('讀取相片失敗，請試另一張圖片', 'danger');
    }
  }

  function bindEvents() {
    // Header buttons
    document.getElementById('btnOpenScanner').addEventListener('click', () => {
      resetAddCarModal();
      openModal('modalAddCar');
    });
    document.getElementById('btnOpenManualAdd').addEventListener('click', () => {
      resetAddCarModal();
      openModal('modalAddCar');
      setTimeout(() => document.getElementById('inputCarName').focus(), 100);
    });
    document.getElementById('btnOpenDupAudit').addEventListener('click', () => {
      renderAuditModal();
      openModal('modalDupAudit');
    });
    document.getElementById('statDupCard').addEventListener('click', () => {
      renderAuditModal();
      openModal('modalDupAudit');
    });
    const openSettingsModal = () => {
      document.getElementById('settingProvider').value = state.settings.provider;
      document.getElementById('settingApiKey').value = state.settings.apiKey;
      if (SB) {
        const cfg = SB.getConfig();
        document.getElementById('settingSbUrl').value = cfg.url || '';
        document.getElementById('settingSbKey').value = cfg.anonKey || '';
        document.getElementById('settingSbBucket').value = cfg.bucket || 'tomica-photos';
        const desc = document.getElementById('supabaseStatusDesc');
        if (state.cloudConnected) {
          desc.innerHTML = `✅ <strong>已連線 Supabase 雲端資料庫</strong>（來源：<code>${cfg.source === 'env' ? '.env' : '手動設定'}</code>，相片儲存於 Storage Bucket <code>${escapeHtml(cfg.bucket)}</code>）。`;
        } else {
          desc.innerHTML = '系統會自動讀取專案根目錄 <code>.env</code> 內嘅 <code>SUPABASE_URL</code> 同 <code>SUPABASE_ANON_KEY</code>。填入後按「重新讀取 .env」即可切換至 Supabase 雲端資料庫及 Storage (<code>tomica-photos</code>)。';
        }
      }
      toggleApiKeyVisibility();
      openModal('modalSettings');
    };
    document.getElementById('btnOpenSettings').addEventListener('click', openSettingsModal);
    document.getElementById('dbStatusBadge').addEventListener('click', openSettingsModal);

    // Close modal buttons & backdrop clicks
    document.querySelectorAll('[data-close-modal]').forEach(btn => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });
    document.querySelectorAll('.modal-backdrop').forEach(backdrop => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) closeModal(backdrop.id);
      });
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        document.querySelectorAll('.modal-backdrop:not(.hidden)').forEach(m => closeModal(m.id));
      }
    });

    // Search & filters
    const searchInput = document.getElementById('searchInput');
    const clearSearchBtn = document.getElementById('btnClearSearch');
    searchInput.addEventListener('input', () => {
      state.filters.search = searchInput.value;
      clearSearchBtn.classList.toggle('hidden', !searchInput.value);
      renderCollection();
    });
    clearSearchBtn.addEventListener('click', () => {
      searchInput.value = '';
      state.filters.search = '';
      clearSearchBtn.classList.add('hidden');
      renderCollection();
      searchInput.focus();
    });

    document.getElementById('seriesGroupBar').addEventListener('click', (e) => {
      const pill = e.target.closest('.series-pill');
      if (!pill) return;
      state.filters.group = pill.dataset.group;
      state.filters.subSeries = '';
      renderSeriesGroupPills();
      renderFilterDropdowns();
      renderCollection();
    });

    document.getElementById('filterSubSeries').addEventListener('change', (e) => {
      state.filters.subSeries = e.target.value;
      renderCollection();
    });
    document.getElementById('filterYear').addEventListener('change', (e) => {
      state.filters.year = e.target.value;
      renderCollection();
    });
    document.getElementById('filterPhoto').addEventListener('change', (e) => {
      state.filters.photo = e.target.value;
      renderCollection();
    });
    document.getElementById('sortSelect').addEventListener('change', (e) => {
      state.filters.sort = e.target.value;
      renderCollection();
    });

    document.getElementById('btnViewGrid').addEventListener('click', () => {
      state.filters.view = 'grid';
      document.getElementById('btnViewGrid').classList.add('active');
      document.getElementById('btnViewList').classList.remove('active');
      renderCollection();
    });
    document.getElementById('btnViewList').addEventListener('click', () => {
      state.filters.view = 'list';
      document.getElementById('btnViewList').classList.add('active');
      document.getElementById('btnViewGrid').classList.remove('active');
      renderCollection();
    });

    const resetFilters = () => {
      state.filters.search = '';
      state.filters.group = 'ALL';
      state.filters.subSeries = '';
      state.filters.year = '';
      state.filters.photo = 'all';
      searchInput.value = '';
      clearSearchBtn.classList.add('hidden');
      document.getElementById('filterPhoto').value = 'all';
      renderSeriesGroupPills();
      renderFilterDropdowns();
      renderCollection();
    };
    document.getElementById('btnResetFilters').addEventListener('click', resetFilters);
    document.getElementById('btnEmptyReset').addEventListener('click', resetFilters);
    document.getElementById('btnEmptyScan').addEventListener('click', () => {
      resetAddCarModal();
      openModal('modalAddCar');
    });

    // Collection card click & quick photo upload
    const quickPhotoInput = document.getElementById('quickCardPhotoInput');
    document.getElementById('collectionContainer').addEventListener('click', (e) => {
      const quickBtn = e.target.closest('[data-quick-photo]');
      if (quickBtn) {
        e.stopPropagation();
        state.quickPhotoTargetId = parseInt(quickBtn.dataset.quickPhoto, 10);
        quickPhotoInput.value = '';
        quickPhotoInput.click();
        return;
      }
      const card = e.target.closest('[data-car-id]');
      if (card) {
        openCarDetailModal(parseInt(card.dataset.carId, 10));
      }
    });

    quickPhotoInput.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file || state.quickPhotoTargetId === null) return;
      const car = state.cars.find(c => c.id === state.quickPhotoTargetId);
      if (!car) return;
      try {
        showToast(state.cloudConnected ? '正在上傳車盒相片至 Supabase Storage...' : '正在處理車盒相片...', 'default');
        const prevPhoto = car.photo;
        const dataUrl = await compressImageDataUrl(file, 900, 0.84);
        car.photo = dataUrl;
        const saved = await repoUpdateCar(car, prevPhoto);
        Object.assign(car, saved);
        renderAll();
        showToast(`已為 #${car.id} 上傳車盒相片${state.cloudConnected ? '至 Supabase Storage' : ''}`, 'ok');
      } catch (err) {
        showToast(err.message || '上傳相片失敗', 'danger');
      }
    });

    // Scanner drop zone & buttons
    const dropZone = document.getElementById('dropZone');
    const boxPhotoInput = document.getElementById('boxPhotoInput');
    const boxCameraInput = document.getElementById('boxCameraInput');

    document.getElementById('btnPickFile').addEventListener('click', (e) => {
      e.stopPropagation();
      boxPhotoInput.value = '';
      boxPhotoInput.click();
    });
    document.getElementById('btnTakePhoto').addEventListener('click', (e) => {
      e.stopPropagation();
      boxCameraInput.value = '';
      boxCameraInput.click();
    });
    document.getElementById('btnChangePhoto').addEventListener('click', () => {
      boxPhotoInput.value = '';
      boxPhotoInput.click();
    });
    document.getElementById('btnRemovePreview').addEventListener('click', () => {
      state.scanner.photoDataUrl = null;
      document.getElementById('photoPreviewWrap').classList.add('hidden');
      document.getElementById('dropZonePlaceholder').classList.remove('hidden');
      document.getElementById('recogStatusBox').classList.add('hidden');
    });
    document.getElementById('btnReRecognize').addEventListener('click', () => {
      if (state.scanner.photoDataUrl) runPhotoRecognition(state.scanner.photoDataUrl);
    });
    document.getElementById('engineConfigBtn').addEventListener('click', () => {
      document.getElementById('settingProvider').value = state.settings.provider;
      document.getElementById('settingApiKey').value = state.settings.apiKey;
      toggleApiKeyVisibility();
      openModal('modalSettings');
    });

    dropZone.addEventListener('click', (e) => {
      if (!state.scanner.photoDataUrl && !e.target.closest('button')) {
        boxPhotoInput.value = '';
        boxPhotoInput.click();
      }
    });
    dropZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropZone.classList.add('drag-over');
    });
    dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag-over'));
    dropZone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropZone.classList.remove('drag-over');
      const file = e.dataTransfer?.files?.[0];
      if (file && file.type.startsWith('image/')) handleBoxFileSelected(file);
    });

    boxPhotoInput.addEventListener('change', (e) => handleBoxFileSelected(e.target.files?.[0]));
    boxCameraInput.addEventListener('change', (e) => handleBoxFileSelected(e.target.files?.[0]));

    // Demo box buttons for immediate testing
    document.getElementById('btnDemoNewCar').addEventListener('click', async () => {
      const dataUrl = generateDemoBoxImage({
        number: 'No.100',
        name: 'LAMBORGHINI REVUELTO',
        subText: 'SCALE 1/64  STANDARD',
        year: '2024'
      });
      state.scanner.photoDataUrl = dataUrl;
      document.getElementById('boxPreviewImg').src = dataUrl;
      document.getElementById('dropZonePlaceholder').classList.add('hidden');
      document.getElementById('photoPreviewWrap').classList.remove('hidden');
      await runPhotoRecognition(dataUrl);
    });

    document.getElementById('btnDemoDupCar').addEventListener('click', async () => {
      const dataUrl = generateDemoBoxImage({
        number: 'No.57',
        name: 'McLaren 720S',
        subText: 'SCALE 1/62  STANDARD',
        year: '2018'
      });
      state.scanner.photoDataUrl = dataUrl;
      document.getElementById('boxPreviewImg').src = dataUrl;
      document.getElementById('dropZonePlaceholder').classList.add('hidden');
      document.getElementById('photoPreviewWrap').classList.remove('hidden');
      await runPhotoRecognition(dataUrl);
    });

    // Live duplicate guard listeners on Add Form
    ['inputCarName', 'inputCarNumber', 'inputCarSeries', 'inputCarGroup', 'inputCarYear'].forEach(id => {
      document.getElementById(id).addEventListener('input', updateLiveDuplicateGuard);
      document.getElementById(id).addEventListener('change', updateLiveDuplicateGuard);
    });

    // Add Car Form submit
    document.getElementById('addCarForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = document.getElementById('inputCarName').value.trim();
      if (!name) {
        showToast('請輸入車仔名稱', 'warn');
        document.getElementById('inputCarName').focus();
        return;
      }

      const number = document.getElementById('inputCarNumber').value.trim();
      const yearRaw = document.getElementById('inputCarYear').value.trim();
      const year = yearRaw ? parseInt(yearRaw, 10) : null;
      const seriesGroup = document.getElementById('inputCarGroup').value;
      const series = document.getElementById('inputCarSeries').value.trim() || seriesGroup;
      const notes = document.getElementById('inputCarNotes').value.trim();

      const submitBtn = document.getElementById('btnSubmitNewCar');
      submitBtn.disabled = true;
      try {
        const draft = {
          photo: state.scanner.photoDataUrl || null,
          name,
          number,
          series,
          rawSeries: series,
          seriesGroup,
          year,
          notes
        };
        const newCar = await repoInsertCar(draft);
        state.cars.push(newCar);
        closeModal('modalAddCar');
        renderAll();
        showToast(`已成功加入 #${newCar.id} ${splitDisplayName(newCar.name).primary}${state.cloudConnected ? '（已同步至 Supabase）' : ''}`, 'ok');
      } catch (err) {
        showToast(err.message || '新增車仔失敗', 'danger');
      } finally {
        submitBtn.disabled = false;
      }
    });

    // Duplicate Audit Modal events
    document.getElementById('quickDupInput').addEventListener('input', (e) => {
      renderQuickDupSearch(e.target.value);
    });
    document.getElementById('btnQuickDupScan').addEventListener('click', () => {
      closeModal('modalDupAudit');
      resetAddCarModal();
      openModal('modalAddCar');
    });
    document.querySelectorAll('.audit-tab').forEach(btn => {
      btn.addEventListener('click', () => {
        state.audit.activeTab = btn.dataset.auditTab;
        renderAuditModal();
      });
    });
    document.getElementById('modalDupAudit').addEventListener('click', async (e) => {
      const editBtn = e.target.closest('[data-audit-edit]');
      if (editBtn) {
        closeModal('modalDupAudit');
        openCarDetailModal(parseInt(editBtn.dataset.auditEdit, 10));
        return;
      }
      const delBtn = e.target.closest('[data-audit-delete]');
      if (delBtn) {
        const id = parseInt(delBtn.dataset.auditDelete, 10);
        const target = state.cars.find(c => c.id === id);
        if (!target || !confirm(`確定刪除 #${id}？`)) return;
        try {
          await repoDeleteCar(target);
          state.cars = state.cars.filter(c => c.id !== id);
          renderAll();
          renderAuditModal();
          showToast(`已刪除重複紀錄 #${id}`, 'ok');
        } catch (err) {
          showToast(err.message || '刪除失敗', 'danger');
        }
        return;
      }
      const dedupeBtn = e.target.closest('[data-dedupe-group]');
      if (dedupeBtn) {
        const idx = parseInt(dedupeBtn.dataset.dedupeGroup, 10);
        const group = state.audit.exactGroups[idx];
        if (!group) return;
        const keep = group.items[0];
        const removeList = group.items.slice(1);
        const removeIds = removeList.map(c => c.id);
        if (!confirm(`確定保留 #${keep.id}，並刪除多餘嘅 ${removeIds.map(x => '#' + x).join('、')}？`)) return;
        try {
          for (const item of removeList) await repoDeleteCar(item);
          state.cars = state.cars.filter(c => !removeIds.includes(c.id));
          renderAll();
          renderAuditModal();
          showToast(`已清理重複組，保留 #${keep.id}`, 'ok');
        } catch (err) {
          showToast(err.message || '清理重複組失敗', 'danger');
        }
      }
    });

    // Detail Modal events
    const detailPhotoInput = document.getElementById('detailPhotoInput');
    document.getElementById('btnDetailUploadPhoto').addEventListener('click', () => {
      detailPhotoInput.value = '';
      detailPhotoInput.click();
    });
    detailPhotoInput.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      const id = parseInt(document.getElementById('editCarId').value, 10);
      const car = state.cars.find(c => c.id === id);
      if (!file || !car) return;
      try {
        showToast(state.cloudConnected ? '正在上傳相片至 Supabase Storage...' : '正在處理相片...', 'default');
        const prevPhoto = car.photo;
        car.photo = await compressImageDataUrl(file, 920, 0.85);
        const saved = await repoUpdateCar(car, prevPhoto);
        Object.assign(car, saved);
        openCarDetailModal(id);
        renderAll();
        showToast(`已更新車盒相片${state.cloudConnected ? '（已存至 Supabase Storage）' : ''}`, 'ok');
      } catch (err) {
        showToast(err.message || '上傳相片失敗', 'danger');
      }
    });
    document.getElementById('btnDetailRemovePhoto').addEventListener('click', async () => {
      const id = parseInt(document.getElementById('editCarId').value, 10);
      const car = state.cars.find(c => c.id === id);
      if (!car) return;
      try {
        const prevPhoto = car.photo;
        car.photo = null;
        const saved = await repoUpdateCar(car, prevPhoto);
        Object.assign(car, saved);
        openCarDetailModal(id);
        renderAll();
        showToast('已移除相片', 'default');
      } catch (err) {
        showToast(err.message || '移除相片失敗', 'danger');
      }
    });

    document.getElementById('editCarForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = parseInt(document.getElementById('editCarId').value, 10);
      const car = state.cars.find(c => c.id === id);
      if (!car) return;
      car.name = document.getElementById('editCarName').value.trim();
      car.number = document.getElementById('editCarNumber').value.trim();
      const y = document.getElementById('editCarYear').value.trim();
      car.year = y ? parseInt(y, 10) : null;
      car.seriesGroup = document.getElementById('editCarGroup').value;
      car.series = document.getElementById('editCarSeries').value.trim() || car.seriesGroup;
      car.notes = document.getElementById('editCarNotes').value.trim();
      try {
        const saved = await repoUpdateCar(car);
        Object.assign(car, saved);
        closeModal('modalCarDetail');
        renderAll();
        showToast(`已儲存 #${car.id} 修改`, 'ok');
      } catch (err) {
        showToast(err.message || '儲存失敗', 'danger');
      }
    });

    document.getElementById('btnDeleteCar').addEventListener('click', async () => {
      const id = parseInt(document.getElementById('editCarId').value, 10);
      const target = state.cars.find(c => c.id === id);
      if (!target || !confirm(`確定要從收藏庫永久刪除 #${id}？`)) return;
      try {
        await repoDeleteCar(target);
        state.cars = state.cars.filter(c => c.id !== id);
        closeModal('modalCarDetail');
        renderAll();
        showToast(`已刪除 #${id}`, 'default');
      } catch (err) {
        showToast(err.message || '刪除失敗', 'danger');
      }
    });

    // Settings Modal events
    const providerSelect = document.getElementById('settingProvider');
    function toggleApiKeyVisibility() {
      const p = providerSelect.value;
      const group = document.getElementById('apiKeyGroup');
      const help = document.getElementById('apiKeyHelp');
      group.classList.toggle('hidden', p === 'local');
      if (p === 'gemini') {
        help.textContent = '可於 Google AI Studio (aistudio.google.com) 免費取得 Gemini API Key，只儲存喺你本機瀏覽器。';
      } else if (p === 'openai') {
        help.textContent = '輸入 OpenAI API Key (sk-...)，使用 GPT-4o mini Vision 識別車盒。';
      }
    }
    providerSelect.addEventListener('change', toggleApiKeyVisibility);

    document.getElementById('btnSaveSupabase').addEventListener('click', async () => {
      if (!SB) return;
      const url = document.getElementById('settingSbUrl').value.trim();
      const key = document.getElementById('settingSbKey').value.trim();
      const bucket = document.getElementById('settingSbBucket').value.trim() || 'tomica-photos';
      SB.saveManualOverride(url, key, bucket);
      await connectAndLoadData();
      renderAll();
      if (state.cloudConnected) {
        closeModal('modalSettings');
        showToast(`已成功連線 Supabase（載入 ${state.cars.length} 架車仔）`, 'ok');
      }
    });

    document.getElementById('btnReloadSupabase').addEventListener('click', async () => {
      await connectAndLoadData();
      renderAll();
      if (state.cloudConnected) {
        closeModal('modalSettings');
        showToast(`已從 .env 成功連線 Supabase（${state.cars.length} 架車仔）`, 'ok');
      } else {
        showToast('.env 尚未填入 SUPABASE_URL 與 SUPABASE_ANON_KEY', 'warn');
      }
    });

    document.getElementById('btnSaveSettings').addEventListener('click', () => {
      state.settings.provider = providerSelect.value;
      state.settings.apiKey = document.getElementById('settingApiKey').value.trim();
      saveSettings();
      showToast('識別設定已儲存', 'ok');
    });

    document.getElementById('btnExportCsv').addEventListener('click', exportCsv);
    document.getElementById('btnExportJson').addEventListener('click', exportJson);

    const importCsvInput = document.getElementById('importCsvInput');
    document.getElementById('btnImportCsv').addEventListener('click', () => {
      importCsvInput.value = '';
      importCsvInput.click();
    });
    importCsvInput.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const text = await file.text();
      const rows = parseCsvRows(text);
      if (rows.length < 2) {
        showToast('CSV 格式不正確或無資料', 'danger');
        return;
      }
      rows.shift(); // header
      let nextId = state.cars.reduce((m, c) => Math.max(m, c.id), 0) + 1;
      let added = 0;
      let skipped = 0;

      const newItems = [];
      for (const r of rows) {
        const name = (r[2] || '').trim();
        if (!name) continue;
        const number = (r[3] || '').trim();
        let rawSeries = (r[4] || '').trim();
        let yearStr = (r[5] || '').trim();
        const extra = (r[6] || '').trim();
        if (!/^\d{4}$/.test(yearStr) && /^\d{4}$/.test(extra)) {
          if (!rawSeries) rawSeries = yearStr;
          yearStr = extra;
        }
        const seriesGroup = classifySeriesGroup(rawSeries, number, name);
        const series = rawSeries || (seriesGroup === '長盒版 (Long Type)' ? 'Tomica Long Type' : '標準版');
        const year = /^\d{4}$/.test(yearStr) ? parseInt(yearStr, 10) : null;

        const dup = evaluateCandidateDuplicates({ name, number, series, seriesGroup, year });
        if (dup.level === 'danger') {
          skipped++;
          continue;
        }
        newItems.push({
          id: nextId++,
          photo: null,
          name,
          number,
          series,
          rawSeries,
          seriesGroup,
          year,
          notes: '',
          createdAt: new Date().toISOString()
        });
        added++;
      }
      if (state.cloudConnected && SB && newItems.length > 0) {
        try {
          const saved = await SB.upsertCars(newItems);
          state.cars.push(...saved);
        } catch (err) {
          showToast(err.message || '匯入至 Supabase 失敗', 'danger');
          return;
        }
      } else {
        state.cars.push(...newItems);
        await dbSaveAllCars(state.cars);
      }
      renderAll();
      closeModal('modalSettings');
      showToast(`CSV 匯入完成：新增 ${added} 架，自動略過重複 ${skipped} 架`, 'ok');
    });

    const importJsonInput = document.getElementById('importJsonInput');
    document.getElementById('btnImportJson').addEventListener('click', () => {
      importJsonInput.value = '';
      importJsonInput.click();
    });
    importJsonInput.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        if (!Array.isArray(parsed)) throw new Error('格式錯誤');
        state.cars = parsed;
        await dbSaveAllCars(state.cars);
        renderAll();
        closeModal('modalSettings');
        showToast(`已成功還原 ${parsed.length} 架車仔備份`, 'ok');
      } catch {
        showToast('JSON 檔案格式不正確', 'danger');
      }
    });

    document.getElementById('btnResetOriginal').addEventListener('click', async () => {
      if (!confirm('確定重設至原始 267 架總表？這會清除目前本機修改同已上傳相片。')) return;
      const initial = await loadInitialJsonData();
      state.cars = initial;
      await dbSaveAllCars(state.cars);
      renderAll();
      closeModal('modalSettings');
      showToast(`已重設至原始 ${state.cars.length} 架總表`, 'ok');
    });
  }

  // =========================================================================
  // BOOTSTRAP
  // =========================================================================
  async function init() {
    loadSettings();
    bindEvents();
    await connectAndLoadData();
    renderAll();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
