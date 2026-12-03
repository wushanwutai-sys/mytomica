// Lightweight zero-dependency Supabase REST + Storage client for TOMICA Vault
window.TomicaSupabase = (() => {
  'use strict';

  const OVERRIDE_KEY = 'tomica_supabase_override_v1';

  const config = {
    url: '',
    anonKey: '',
    bucket: 'tomica-photos',
    source: 'none' // 'env' | 'manual' | 'none'
  };

  function toAppCar(row) {
    return {
      id: Number(row.id),
      photo: row.photo || null,
      name: row.name || '',
      number: row.number || '',
      series: row.series || '標準版',
      rawSeries: row.raw_series || '',
      seriesGroup: row.series_group || '標準版 (紅白盒)',
      year: row.year !== null && row.year !== undefined ? Number(row.year) : null,
      notes: row.notes || '',
      createdAt: row.created_at || new Date().toISOString()
    };
  }

  function toDbRow(car, includeId = false) {
    const row = {
      photo: car.photo || null,
      name: car.name,
      number: car.number || '',
      series: car.series || '標準版',
      raw_series: car.rawSeries || car.series || '',
      series_group: car.seriesGroup || '標準版 (紅白盒)',
      year: car.year ? Number(car.year) : null,
      notes: car.notes || ''
    };
    if (includeId && car.id) row.id = Number(car.id);
    return row;
  }

  function authHeaders(extra = {}) {
    return {
      'apikey': config.anonKey,
      'Authorization': `Bearer ${config.anonKey}`,
      ...extra
    };
  }

  async function initConfig() {
    // 1. Try reading from local server's /api/config.json (backed by .env)
    try {
      const resp = await fetch('./api/config.json', { cache: 'no-cache' });
      if (resp.ok) {
        const envCfg = await resp.json();
        if (envCfg.supabaseUrl && envCfg.supabaseAnonKey) {
          config.url = envCfg.supabaseUrl.replace(/\/+$/, '');
          config.anonKey = envCfg.supabaseAnonKey;
          config.bucket = envCfg.storageBucket || 'tomica-photos';
          config.source = 'env';
          return { ...config };
        }
      }
    } catch {
      // Opened via file:// or server without /api/config.json
    }

    // 2. Fallback to manual browser override (if user entered in Settings)
    try {
      const saved = JSON.parse(localStorage.getItem(OVERRIDE_KEY) || '{}');
      if (saved.url && saved.anonKey) {
        config.url = saved.url.replace(/\/+$/, '');
        config.anonKey = saved.anonKey;
        config.bucket = saved.bucket || 'tomica-photos';
        config.source = 'manual';
        return { ...config };
      }
    } catch {
      // ignore
    }

    config.url = '';
    config.anonKey = '';
    config.source = 'none';
    return { ...config };
  }

  function saveManualOverride(url, anonKey, bucket = 'tomica-photos') {
    const cleanUrl = (url || '').trim().replace(/\/+$/, '');
    const cleanKey = (anonKey || '').trim();
    const cleanBucket = (bucket || 'tomica-photos').trim();
    if (!cleanUrl || !cleanKey) {
      localStorage.removeItem(OVERRIDE_KEY);
      config.url = '';
      config.anonKey = '';
      config.source = 'none';
    } else {
      localStorage.setItem(OVERRIDE_KEY, JSON.stringify({ url: cleanUrl, anonKey: cleanKey, bucket: cleanBucket }));
      config.url = cleanUrl;
      config.anonKey = cleanKey;
      config.bucket = cleanBucket;
      config.source = 'manual';
    }
  }

  function isConfigured() {
    return Boolean(config.url && config.anonKey);
  }

  function getConfig() {
    return { ...config };
  }

  async function listCars() {
    const resp = await fetch(`${config.url}/rest/v1/tomica_cars?select=*&order=id.asc`, {
      headers: authHeaders({ 'Range': '0-9999' })
    });
    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`讀取 Supabase 失敗 (HTTP ${resp.status}): ${text.slice(0, 140)}`);
    }
    const rows = await resp.json();
    return rows.map(toAppCar);
  }

  async function insertCar(car) {
    const resp = await fetch(`${config.url}/rest/v1/tomica_cars`, {
      method: 'POST',
      headers: authHeaders({
        'Content-Type': 'application/json',
        'Prefer': 'return=representation'
      }),
      body: JSON.stringify(toDbRow(car, false))
    });
    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`新增至 Supabase 失敗 (HTTP ${resp.status}): ${text.slice(0, 140)}`);
    }
    const rows = await resp.json();
    return toAppCar(rows[0]);
  }

  async function upsertCars(cars) {
    const payload = cars.map(c => toDbRow(c, Boolean(c.id)));
    const resp = await fetch(`${config.url}/rest/v1/tomica_cars?on_conflict=id`, {
      method: 'POST',
      headers: authHeaders({
        'Content-Type': 'application/json',
        'Prefer': 'resolution=merge-duplicates,return=representation'
      }),
      body: JSON.stringify(payload)
    });
    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`批次寫入 Supabase 失敗 (HTTP ${resp.status}): ${text.slice(0, 140)}`);
    }
    const rows = await resp.json();
    return rows.map(toAppCar);
  }

  async function updateCar(id, car) {
    const resp = await fetch(`${config.url}/rest/v1/tomica_cars?id=eq.${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: authHeaders({
        'Content-Type': 'application/json',
        'Prefer': 'return=representation'
      }),
      body: JSON.stringify(toDbRow(car, false))
    });
    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`更新 Supabase 失敗 (HTTP ${resp.status}): ${text.slice(0, 140)}`);
    }
    const rows = await resp.json();
    return rows[0] ? toAppCar(rows[0]) : car;
  }

  async function deleteCar(id, photoUrl = null) {
    const resp = await fetch(`${config.url}/rest/v1/tomica_cars?id=eq.${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: authHeaders()
    });
    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`刪除 Supabase 紀錄失敗 (HTTP ${resp.status}): ${text.slice(0, 140)}`);
    }
    if (photoUrl) {
      deletePhotoByUrl(photoUrl).catch(() => {});
    }
  }

  function dataUrlToBlob(dataUrl) {
    const [meta, b64] = dataUrl.split(',');
    const mimeMatch = meta.match(/data:([^;]+);/);
    const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return { blob: new Blob([bytes], { type: mime }), mime };
  }

  async function uploadPhoto(dataUrl, prefix = 'box') {
    if (!dataUrl || !dataUrl.startsWith('data:')) return dataUrl;
    const { blob, mime } = dataUrlToBlob(dataUrl);
    const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg';
    const safePrefix = String(prefix).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'box';
    const objectPath = `boxes/${safePrefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.${ext}`;

    const uploadUrl = `${config.url}/storage/v1/object/${encodeURIComponent(config.bucket)}/${objectPath}`;
    const resp = await fetch(uploadUrl, {
      method: 'POST',
      headers: authHeaders({
        'Content-Type': mime,
        'x-upsert': 'true'
      }),
      body: blob
    });

    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`上傳相片至 Supabase Storage 失敗 (HTTP ${resp.status}): ${text.slice(0, 140)}`);
    }

    return `${config.url}/storage/v1/object/public/${encodeURIComponent(config.bucket)}/${objectPath}`;
  }

  async function deletePhotoByUrl(photoUrl) {
    if (!photoUrl || !config.url) return;
    const marker = `/storage/v1/object/public/${config.bucket}/`;
    const idx = photoUrl.indexOf(marker);
    if (idx === -1) return;
    const objectPath = photoUrl.slice(idx + marker.length);
    if (!objectPath) return;

    await fetch(`${config.url}/storage/v1/object/${encodeURIComponent(config.bucket)}/${objectPath}`, {
      method: 'DELETE',
      headers: authHeaders()
    });
  }

  return {
    initConfig,
    saveManualOverride,
    isConfigured,
    getConfig,
    listCars,
    insertCar,
    upsertCars,
    updateCar,
    deleteCar,
    uploadPhoto,
    deletePhotoByUrl
  };
})();
