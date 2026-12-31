import type { Archive, Bootstrap, Car, Change, CollectReport, CvDuplicateReport, DataLossItem, DisputedResponse, JunkTrainStatus, MergeConflict, PhotoDuplicateReport, PlateUncertainResponse, ReusedPhotoGroup, SyncReport, SyncRun, VinAudit } from '../types';

const base = '/api';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(base + path, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers || {}) },
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    console.error('Bad API response for', base + path, text.slice(0, 200));
    throw new Error(`Некорректный ответ сервера: ${text.slice(0, 120)}`);
  }
  if (!res.ok || data?.ok === false) {
    throw new Error(data?.error || `Ошибка ${res.status}`);
  }
  return data as T;
}

export const api = {
  bootstrap: () => request<Bootstrap>('/bootstrap'),
  car: (id: string) => request<{ car: Car }>(`/cars/${encodeURIComponent(id)}`),
  createCar: (payload: Record<string, unknown>) =>
    request<{ id?: string; registryNo?: string; car?: Car; duplicate?: boolean; existing?: any[] }>('/cars', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateCar: (id: string, payload: Record<string, unknown>, batchId?: string) =>
    request<{ car: Car; changed: { field: string }[] }>(`/cars/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(batchId ? { ...payload, batchId } : payload),
    }),
  batches: () => request<{ batches: { id: string; ts: string; changes: number; cars: number; fields: string[]; pending: number; reverted: boolean }[] }>('/batches'),
  revertBatch: (id: string) =>
    request<{ revertedCars: number; revertedFields: number }>(`/batches/${encodeURIComponent(id)}/revert`, { method: 'POST' }),
  backups: () => request<{ files: { name: string; size: number; mtime: string }[] }>('/backups'),
  createBackup: () => request<{ file: string }>('/backups', { method: 'POST' }),
  dbIntegrity: () => request<{ ok: boolean; result: string; counts: { cars: number; photos: number } }>('/db/integrity'),
  deleteCar: (id: string) =>
    request<{ deleted: boolean }>(`/cars/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  addPhoto: (id: string, photo: { url: string; year?: number | null; caption?: string | null }) =>
    request<{ car: Car }>(`/cars/${encodeURIComponent(id)}/photos`, {
      method: 'POST',
      body: JSON.stringify(photo),
    }),
  uploadPhoto: (id: string, payload: { image: string; filename?: string; year?: number | null; caption?: string | null; kind?: string }) =>
    request<{ car: Car; url: string }>(`/cars/${encodeURIComponent(id)}/photos/upload`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deletePhoto: (photoId: number) => request<{ deleted: boolean }>(`/photos/${photoId}`, { method: 'DELETE' }),
  updatePhotoAttr: (photoId: number, patch: { angle?: string | null; photo_type?: string | null }) =>
    request<any>(`/photos/${photoId}/attr`, { method: 'POST', body: JSON.stringify(patch) }),
  disputedPhotos: () => request<DisputedResponse>('/photos/disputed'),
  disputePhotos: (ids: number[], reason?: string) =>
    request<{ updated: number; skipped: number }>('/photos/disputed', {
      method: 'POST',
      body: JSON.stringify({ ids, reason }),
    }),
  deleteDisputed: (ids: number[]) =>
    request<{ hidden: number; skipped: number; deleted?: number }>('/photos/disputed/delete', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),
  restoreDisputed: (ids: number[]) =>
    request<{ restored: number; skipped: number }>('/photos/disputed/restore', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),
  junkTrainStatus: () => request<JunkTrainStatus>('/photos/disputed/train'),
  junkRecognize: () => request<{ started: boolean; pid: number }>('/photos/disputed/recognize', { method: 'POST' }),
  junkRecognizeStatus: () => request<{ running: boolean; startedAt: string | null; pid: number | null; log: string }>('/photos/disputed/recognize'),
  photoAttrRun: () => request<{ started: boolean; pid: number }>('/photos/attr/run', { method: 'POST' }),
  photoAttrStatus: () => request<{ running: boolean; startedAt: string | null; pid: number | null; log: string }>('/photos/attr/run'),
  photoAttrRetrain: () => request<{ started: boolean; pid: number }>('/photos/attr/retrain', { method: 'POST' }),
  photoAttrRetrainStatus: () => request<{ running: boolean; startedAt: string | null; pid: number | null; log: string }>('/photos/attr/retrain'),
  photoAttrReport: () => request<{ weak: { photoId: number; registryNo: string; url: string; angle: string; angleConf: number; photoType: string; photoTypeConf: number }[]; weakCount: number; generatedAt: string | null }>('/photos/attr/report'),
  retrainJunk: () => request<{ started: boolean; pid: number }>('/photos/disputed/train', { method: 'POST' }),
  importData: (payload: string, dryRun: boolean, format?: 'json' | 'csv') =>
    request<{ dryRun: boolean; added: number; updated: number; skipped: number; results: any[] }>('/import', {
      method: 'POST',
      body: JSON.stringify({ payload, dryRun, format }),
    }),
  sync: (dryRun: boolean, only?: string[] | null) =>
    request<{ report: SyncReport }>('/sync', {
      method: 'POST',
      body: JSON.stringify({ dryRun, only: only ?? null }),
    }),
  runs: () => request<{ runs: SyncRun[] }>('/sync/runs'),
  archive: () => request<Archive>('/archive'),
  collect: (only?: string[], limit?: number) =>
    request<{ report: CollectReport }>('/collect', {
      method: 'POST',
      body: JSON.stringify({ only: only ?? null, limit }),
    }),
  history: (limit = 40) => request<{ changes: Change[] }>(`/history?limit=${limit}`),
  revertChange: (id: number) =>
    request<{ car: Car; reverted: number }>(`/changes/${id}/revert`, { method: 'POST' }),
  recognizePlate: (image: string, hints?: string[]) =>
    request<{ text: string; plates: string[]; candidates: string[] }>('/plate/recognize', {
      method: 'POST',
      body: JSON.stringify({ image, hints: hints || [] }),
    }),
  validatePlate: (plate: string, country?: string | null) =>
    request<{ canon: string; country: string | null; display: string; valid: boolean; region: string | null; regionCode: string | null }>('/plate/validate', {
      method: 'POST',
      body: JSON.stringify({ plate, country }),
    }),
  vinAudit: () => request<VinAudit>('/vin/audit'),
  reusedPhotos: () => request<{ groups: ReusedPhotoGroup[] }>('/photos/reused'),
  photoDuplicates: () => request<PhotoDuplicateReport>('/photos/duplicates'),
  cvDuplicates: (threshold = 10) => request<CvDuplicateReport>(`/photos/cv-duplicates?threshold=${threshold}`),
  conflicts: (resolved = false) => request<{ conflicts: MergeConflict[] }>(`/conflicts${resolved ? '?resolved=1' : ''}`),
  dataLoss: () => request<{ items: DataLossItem[] }>('/data-loss'),
  plateUncertain: () => request<PlateUncertainResponse>('/plates/uncertain'),
  retrainPlate: () => request<{ started: boolean; pid: number }>('/plate/retrain', { method: 'POST' }),
  plateRetrainStatus: () => request<{ running: boolean; startedAt: string | null; pid: number | null; log: string }>('/plate/retrain'),
  plateRecognizeRun: () => request<{ started: boolean; pid: number }>('/plates/recognize', { method: 'POST' }),
  plateRecognizeRunStatus: () => request<{ running: boolean; startedAt: string | null; pid: number | null; log: string }>('/plates/recognize'),
  plateModel: () =>
    request<{
      trainedAt: string | null;
      goldExamples: number;
      trainRows: number;
      testRows: number;
      confusionPairs: number;
      templates: Record<string, number>;
      templatesCount?: number;
      dataset?: string | null;
      goldBySource?: Record<string, number>;
      byTemplate?: Record<string, { n: number; beforeExactPct?: number; afterExactPct?: number; afterExact?: number; beforeExact?: number }>;
      before: { exact: number; exactPct: number; within1: number; within1Pct: number; farWrong: number; high?: number; highExact?: number; precision?: number } | null;
      after: { exact: number; exactPct: number; within1: number; within1Pct: number; farWrong: number; high?: number; highExact?: number; precision?: number } | null;
      examples: number;
      cases?: { gold: string; country: string; before: string; after: string; beforeDist: number; afterDist: number }[];
      byCountry: Record<string, { n: number; before: number; after: number; beforeExactPct?: number; afterExactPct?: number; beforeExact?: number; afterExact?: number; beforeWithin1?: number; afterWithin1?: number }>;
      stages?: {
        examples: number;
        detectedPct: number;
        countryOkPct: number;
        templateOkPct: number;
        beforePrecisionPct: number;
        afterPrecisionPct: number;
        afterExactPct: number;
        highConfidence: number;
        highExact: number;
      } | null;
    }>('/plate/model'),
  plateReport: () => request<{ report: any }>('/plates/report'),
  resolveConflict: (id: number, resolution?: string) => request<{ ok: boolean }>(`/conflicts/${id}/resolve`, { method: 'POST', body: JSON.stringify({ resolution }) }),
  fillRegions: () =>
    request<{ filled: number; total: number; details: any[] }>('/cars/fill-regions', { method: 'POST' }),
  recognizeColor: (id: string) =>
    request<{ car: Car; color: string; source: string }>(`/cars/${encodeURIComponent(id)}/recognize-color`, {
      method: 'POST',
    }),
  retrainColor: () => request<{ started: boolean; pid: number }>('/color/retrain', { method: 'POST' }),
  colorRetrainStatus: () => request<{ running: boolean; startedAt: string | null; pid: number | null; log: string }>('/color/retrain'),
  colorRecognize: () => request<{ started: boolean; pid: number }>('/color/recognize', { method: 'POST' }),
  colorRecognizeStatus: () => request<{ running: boolean; startedAt: string | null; pid: number | null; log: string }>('/color/recognize'),
  retrainSeries: () => request<{ started: boolean; pid: number }>('/series/retrain', { method: 'POST' }),
  seriesRetrainStatus: () => request<{ running: boolean; startedAt: string | null; pid: number | null; log: string }>('/series/retrain'),
  seriesRecognize: () => request<{ started: boolean; pid: number }>('/series/recognize', { method: 'POST' }),
  seriesRecognizeStatus: () => request<{ running: boolean; startedAt: string | null; pid: number | null; log: string }>('/series/recognize'),
  colorWeak: () => request<{ weak: { registryNo: string; before: string; pred: string; conf: number }[]; generatedAt: string | null; summary?: { generatedAt?: string | null; model?: string | null; evalAcc?: number | null; prevEvalAcc?: number | null; evalHumanAcc?: number | null; prevEvalHumanAcc?: number | null; total?: number | null; changed?: number | null; same?: number | null; weak?: number | null; noPhoto?: number | null } | null }>('/color/weak'),
  bodyWeak: () => request<{ weak: { registryNo: string; body: string; pred?: string | null; conf?: number | null; reason: string }[]; generatedAt: string | null; model?: { holdout?: { all?: number; human?: number; auto?: number }; trainedAt?: string; features?: string } | null; stats?: { applied?: number; written?: number } | null }>('/body/weak'),
  retrainBody: () => request<{ started: boolean; pid: number }>('/body/retrain', { method: 'POST' }),
  bodyRetrainStatus: () => request<{ running: boolean; startedAt: string | null; pid: number | null; log: string }>('/body/retrain'),
  bodyRecognize: () => request<{ started: boolean; pid: number }>('/body/recognize', { method: 'POST' }),
  bodyRecognizeStatus: () => request<{ running: boolean; startedAt: string | null; pid: number | null; log: string }>('/body/recognize'),
  seriesWeak: () => request<{ weak: { registryNo: string; series: string; pred?: string | null; conf?: number | null; reason: string }[]; generatedAt: string | null; summary?: { generatedAt?: string | null; model?: string | null; evalAcc?: number | null; prevEvalAcc?: number | null; evalHumanAcc?: number | null; prevEvalHumanAcc?: number | null; total?: number | null; weak?: number | null; updated?: number | null; noPhoto?: number | null } | null }>('/series/weak'),
  plateLookup: (plate: string) =>
    request<{ plate: string; cars: Car[]; links: { label: string; url: string }[] }>(`/plate/lookup?plate=${encodeURIComponent(plate)}`),
  duplicates: () => request<{ groups: { reason: string; key: string; score?: number; cars: Car[] }[] }>('/duplicates'),
  mergedDuplicates: () =>
    request<{
      merged: {
        id: number;
        ts: string;
        mergedRegistryNo: string;
        keepRegistryNo: string;
        keepId: string | null;
        year: number | null;
        body: string | null;
        plate: string | null;
        source: string | null;
        city: string | null;
      }[];
    }>('/duplicates/merged'),
  carDuplicates: (id: string) => request<{ groups: { reason: string; key: string; score?: number; cars: Car[] }[] }>(`/cars/${encodeURIComponent(id)}/duplicates`),
  mergeCars: (keep: string, drop: string) =>
    request<{ car: Car }>('/duplicates/merge', { method: 'POST', body: JSON.stringify({ keep, drop }) }),
  dismissDuplicate: (a: string, b: string) =>
    request<{ ok: boolean }>('/duplicates/dismiss', { method: 'POST', body: JSON.stringify({ a, b }) }),
  nomerogramFetch: (url: string) =>
    request<{ ok: boolean; url: string; plate: string; photos: string[]; region: string; count: number; carId: string | null; registryNo: string | null }>('/nomerogram/fetch', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),
  nomerogramImport: (payload: { url?: string; carId?: string; plate?: string; photos?: string[] }) =>
    request<{ car: Car; added: number; plate: string; photoCount: number }>('/nomerogram/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  nomerogramImportPhotos: (payload: { carId?: string; plate?: string; photos: (string | { url: string; year?: number | null; caption?: string })[] }) =>
    request<{ car: Car; added: number }>('/nomerogram/import-photos', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  nomerogramBatch: () =>
    request<{
      report: null | {
        generatedAt: string;
        archive: { plates: number };
        totals: {
          plates: number; imported: number; photosAdded: number;
          notInNomerogram: number; pageKnownNoArchive: number; notChecked: number; fetchFailed: number;
        };
        entries: { plate: string; status: string; region?: string; photos?: number; added?: number; pageUrl?: string; note?: string }[];
      };
      search: null | { checked: number; method: string; generatedAt: string };
      job: { running: boolean; startedAt: string | null; pid: number | null };
      log: string;
    }>('/nomerogram/batch'),
  nomerogramBatchStart: (payload: { limit?: number; importOnly?: boolean; noImport?: boolean } = {}) =>
    request<{ started: boolean; pid: number }>('/nomerogram/batch', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  exportUrl: (format: 'csv' | 'json') => `${base}/export?format=${format}`,
  exportWeakUrl: (format: 'csv' | 'json') => `${base}/export/weak?format=${format}`,
};
