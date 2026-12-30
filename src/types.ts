export type Series = 'E1' | 'E2';

export interface Photo {
  id: number;
  car_id: string;
  url: string;
  year: number | null;
  caption: string | null;
  kind: string;
  position: number;
  angle?: string | null;
  angle_conf?: number | null;
  photo_type?: string | null;
  photo_type_conf?: number | null;
  attr_source?: string | null;
}

export interface Change {
  id: number;
  ts: string;
  car_id: string | null;
  registry_no: string | null;
  action: string;
  field: string | null;
  old_value: string | null;
  new_value: string | null;
  note: string | null;
  reverted?: number | null;
}

export interface Car {
  id: string;
  registry_no: string;
  series: Series;
  series_source?: string | null;
  year: number;
  year_confidence?: string | null;
  build_date: string | null;
  body: string;
  body_source?: string | null;
  doors: number | null;
  engine_label: string | null;
  engine_code: string | null;
  displacement: number | null;
  power: number | null;
  fuel: string | null;
  transmission: string | null;
  drivetrain: string | null;
  color_name: string | null;
  color_hex: string | null;
  color_simple: string | null;
  color_source: string | null;
  country: string | null;
  city: string | null;
  city_source?: string | null;
  region?: string | null;
  price: number | null;
  currency: string | null;
  mileage: number | null;
  status: string;
  source: string;
  source_url: string | null;
  source_id: string | null;
  sources?: string[] | null;
  vin: string | null;
  plate: string | null;
  plate_source?: string | null;
  owner: string | null;
  notes: string | null;
  features: string[];
  demo: boolean;
  created_at: string;
  updated_at: string;
  last_seen_at: string | null;
  photos: Photo[];
  history?: Change[];
}

export interface EngineRef {
  code: string;
  label: string;
  cc: number;
  ps: number;
  fuel: 'petrol' | 'diesel';
  series: string[];
  years: string;
}

export interface ModelRef {
  code: string;
  name: string;
  years: string;
  from: number;
  to: number;
  summary: string;
  bodies: string[];
  engines: string[];
  note: string;
}

export interface Reference {
  models: ModelRef[];
  engines: EngineRef[];
  bodies: { key: string; label: string; short: string }[];
  statuses: { key: string; label: string }[];
  sources: { key: string; label: string; site: string }[];
  colors: { name: string; hex: string }[];
  transmissions: { key: string; label: string }[];
  countries: { name: string; cis: boolean }[];
  cisCountries: string[];
}

export interface Stats {
  total: number;
  photos: number;
  disputedPhotos?: number;
  bySeries: Record<string, number>;
  byStatus: Record<string, number>;
  bySource: { source: string; count: number }[];
  byCountry: { country: string; count: number }[];
  cis: number;
  yearMin: number | null;
  yearMax: number | null;
  lastSync: string | null;
  lastUpdated: string | null;
}

export interface Facets {
  countries: { country: string; count: number }[];
  colors: { name: string; hex: string | null; count: number }[];
  colorsSimple: { name: string; hex: string | null; count: number }[];
  engines: { code: string | null; label: string | null; count: number }[];
  bodies: { body: string; count: number }[];
  years: { year: number; count: number }[];
}

export interface SourceStatus {
  key: string;
  label: string;
  site: string;
  kind: 'local' | 'http' | 'external' | 'open';
  description: string;
  enabled: boolean;
  reason?: string;
}

export interface Bootstrap {
  cars: Car[];
  stats: Stats;
  facets: Facets;
  reference: Reference;
  syncSources: SourceStatus[];
  inbox: string;
}

export interface SyncRun {
  id: number;
  started_at: string;
  finished_at: string | null;
  trigger: string;
  sources: string | null;
  added: number;
  updated: number;
  skipped: number;
  errors: number;
  status: string;
  log: string[];
}

export interface ReusedPhotoGroup {
  hash: string;
  count: number;
  urls: string[];
  cars: { id: string; registry_no: string }[];
}

export interface PhotoDuplicateWithin {
  carId: string;
  registryNo: string;
  duplicates: { kind: 'url' | 'phash'; value: string; count: number }[];
}

export interface PhotoDuplicateAcross {
  url?: string;
  hash?: string;
  cars: { id: string; registry_no: string }[];
}

export interface PhotoDuplicateReport {
  within: PhotoDuplicateWithin[];
  acrossUrl: PhotoDuplicateAcross[];
  acrossPhash: PhotoDuplicateAcross[];
}

export interface CvDuplicateNear {
  distance: number;
  cars: { id: string; registry_no: string }[];
  urls: string[];
}

export interface CvDuplicateReport {
  threshold: number;
  total: number;
  exactDhash: { hash: string; cars: { id: string; registry_no: string }[] }[];
  colorGroups: { hash: string; cars: { id: string; registry_no: string }[] }[];
  nearDhash: CvDuplicateNear[];
}

export interface DataLossItem {
  registryNo: string;
  sources: string[];
  missing: string[];
}

export interface MergeConflict {
  id: number;
  carId: string;
  registryNo: string;
  field: string;
  keepValue: string | null;
  dropValue: string | null;
  dropRegistryNo: string | null;
  dropSource: string | null;
  createdAt: string;
  resolved: boolean;
  resolution: string | null;
}

export interface VinIssue {
  carId: string;
  registryNo: string;
  vin: string;
  year: number;
  kind: 'vin' | 'chassis' | 'unknown';
  modelYear: number | null;
  checksumOk: boolean | null;
  warnings: string[];
}

export interface PlateReportEntry {
  carId: string;
  registryNo: string;
  source: string;
  year: number;
  status: 'no-photos' | 'not-recognized' | 'conflict' | 'written' | 'would-write';
  photos?: number;
  plate?: string | null;
  country?: string | null;
  template?: string | null;
  countryConfidence?: string | null;
  typeConfidence?: string | null;
  crops?: number;
  votes?: number;
  candidates?: string[];
  note?: string;
}

export interface PlateUncertainResponse {
  items: PlateReportEntry[];
  generatedAt: string | null;
  partial: boolean;
  processed: number;
  total: number;
  written: number;
}

export interface DisputedPhoto {
  id: number;
  car_id: string | null;
  registry_no: string | null;
  year: number | null;
  series: string | null;
  plate: string | null;
  city: string | null;
  country: string | null;
  url: string;
  caption: string | null;
  kind: string | null;
  phash: string | null;
  reason: string | null;
  disputed_at: string | null;
  candidate?: number;
  probability?: number | null;
}

export interface JunkModelReport {
  trainedAt: string;
  labels: number;
  used?: number;
  junk: number;
  keep: number;
  embedModel?: string;
  folds?: number;
  foldAuc: number | null;
  foldAccuracy?: number | null;
  foldPrecisionJunk?: number | null;
  foldRecallJunk?: number | null;
  threshold?: number;
  oofAuc?: number | null;
  oofAccuracy?: number | null;
  oofPrecisionJunk?: number | null;
  oofRecallJunk?: number | null;
  byFold?: { fold: number; n: number; junk: number; auc: number | null }[];
}

export interface DisputedResponse {
  items: DisputedPhoto[];
  total: number;
  labels: { junk: number; keep: number; total: number };
  model: JunkModelReport | null;
  candidates?: { formed: number; available: number; excluded: { id: number; reason: string }[] };
  manual?: { restored: number; hidden: number; history: any[] };
}

export interface JunkScanResult {
  total: number;
  scored: number;
  missing: number;
  newEmbed: number | null;
  threshold: number;
  autoThreshold: number;
  candidates: number;
  added: number;
  restored: number;
  skippedKeep: number;
  seconds: number | null;
}

export interface JunkJobStatus {
  running?: boolean;
  phase?: string;
  label?: string;
  done?: number;
  total?: number;
  percent?: number;
  startedAt?: string;
  updatedAt?: string;
  finishedAt?: string | null;
  error?: string | null;
  scan?: JunkScanResult | null;
}

export interface JunkTrainStatus {
  running: boolean;
  pending?: boolean;
  startedAt: string | null;
  pid: number | null;
  log: string;
  report: JunkModelReport | null;
  job?: JunkJobStatus | null;
}

export interface VinAudit {
  total: number;
  vin: number;
  chassis: number;
  invalid: number;
  yearMismatch: number;
  issues: VinIssue[];
}

export interface ArchivePhoto {
  id: number;
  key: string;
  title: string;
  file: string;
  page_url: string | null;
  author: string | null;
  license: string | null;
  license_url: string | null;
  series: string | null;
  year: number | null;
  width: number | null;
  height: number | null;
  fetched_at: string;
}

export interface ArchiveFact {
  id: number;
  lang: string;
  title: string;
  url: string | null;
  extract: string | null;
  fetched_at: string;
}

export interface Archive {
  photos: ArchivePhoto[];
  facts: ArchiveFact[];
  stats: {
    photos: number;
    bySeries: Record<string, number>;
    facts: number;
    lastFetched: string | null;
  };
}

export interface CollectReport {
  started_at: string;
  finished_at: string | null;
  cis: SyncReport | null;
  rdw: SyncReport | null;
  commons: { added: number; skipped: number; downloaded: number; detail: string } | null;
  wikipedia: { added: number; detail: string } | null;
  log: string[];
  archive: Archive['stats'];
}

export interface SyncReport {
  id?: number;
  dryRun: boolean;
  trigger: string;
  sources: string[];
  added: number;
  updated: number;
  skipped: number;
  errors: number;
  status: string;
  log: string[];
  preview: { action: string; registryNo: string; changes: string[]; year: number }[];
}
