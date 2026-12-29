import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileText,
  Lock,
  Printer,
  Shield,
  Unlock,
  Upload,
  X,
} from 'lucide-react';
import {
  decryptBackupPayload,
  encryptBackupPayload,
  exportBackupPayload,
  isEncryptedBackupPayload,
  MAX_BACKUP_IMPORT_BYTES,
  parsePlainBackupPayload,
  summarizeVehicleHealth,
  type EncryptedBackupEnvelope,
} from '../lib/backup';
import { evaluatePartHealth } from '../lib/carResolver';
import { exportServiceHistoryCsv } from '../lib/maintenanceIntel';
import { formatCurrency } from '../lib/receiptStore';
import type { PersistedGarageState } from '../lib/storage';
import { useGarageStore } from '../store/useGarageStore';
import type {
  PartServiceRecord,
  PartZone,
  Vehicle,
} from '../types/vehicle';

export interface BackupReportModalProps {
  mode: 'backup' | 'report';
  activeVehicle: Vehicle | null;
  onClose: () => void;
}

interface FlattenedServiceEntry {
  partId: string;
  partName: string;
  partZone: PartZone;
  record: PartServiceRecord;
}

function getDateStamp(): string {
  return new Date().toISOString().slice(0, 10);
}

function formatDisplayDate(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(parsed));
}

function triggerJsonDownload(payload: unknown, fileName: string): void {
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function triggerCsvDownload(csvText: string, fileName: string): void {
  const blob = new Blob([csvText], {
    type: 'text/csv;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function countRestoreStats(state: PersistedGarageState): {
  vehicleCount: number;
  partCount: number;
  serviceCount: number;
} {
  let partCount = 0;
  let serviceCount = 0;
  for (const vehicle of state.vehicles) {
    partCount += vehicle.parts.length;
    for (const part of vehicle.parts) {
      serviceCount += part.serviceHistory.length;
    }
  }
  return {
    vehicleCount: state.vehicles.length,
    partCount,
    serviceCount,
  };
}

export function BackupReportModal({
  mode,
  activeVehicle,
  onClose,
}: BackupReportModalProps) {
  const vehicles = useGarageStore((s) => s.vehicles);
  const activeVehicleId = useGarageStore((s) => s.activeVehicleId);
  const viewMode = useGarageStore((s) => s.viewMode);
  const selectedPartId = useGarageStore((s) => s.selectedPartId);
  const replaceGarageState = useGarageStore((s) => s.replaceGarageState);

  // Encrypted export state
  const [exportPassword, setExportPassword] = useState('');
  const [exportPasswordConfirm, setExportPasswordConfirm] = useState('');
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  // Import / restore state
  const [pendingEncrypted, setPendingEncrypted] =
    useState<EncryptedBackupEnvelope | null>(null);
  const [pendingFileName, setPendingFileName] = useState<string>('');
  const [unlockPassword, setUnlockPassword] = useState('');
  const [unlockBusy, setUnlockBusy] = useState(false);
  const [pendingRestore, setPendingRestore] =
    useState<PersistedGarageState | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const currentSnapshot = useMemo<PersistedGarageState>(
    () => ({
      version: 1,
      vehicles,
      activeVehicleId,
      viewMode,
      selectedPartId,
    }),
    [vehicles, activeVehicleId, viewMode, selectedPartId],
  );

  const reportSummary = useMemo(
    () => (activeVehicle ? summarizeVehicleHealth(activeVehicle) : null),
    [activeVehicle],
  );

  const reportFlaggedParts = useMemo(() => {
    if (!activeVehicle) return [];
    return activeVehicle.parts
      .map((part) => ({
        part,
        health: evaluatePartHealth(part, activeVehicle.odometerKm),
      }))
      .filter(
        ({ health }) =>
          health.isOverdue ||
          health.effectiveStatus === 'attention' ||
          health.effectiveStatus === 'repairing' ||
          health.isDueSoon,
      );
  }, [activeVehicle]);

  const reportTimeline = useMemo<FlattenedServiceEntry[]>(() => {
    if (!activeVehicle) return [];
    const entries: FlattenedServiceEntry[] = [];
    for (const part of activeVehicle.parts) {
      for (const record of part.serviceHistory) {
        entries.push({
          partId: part.id,
          partName: part.name,
          partZone: part.zone,
          record,
        });
      }
    }
    return entries.sort((a, b) => {
      const diff = Date.parse(b.record.date) - Date.parse(a.record.date);
      if (Number.isFinite(diff) && diff !== 0) {
        return diff;
      }
      return b.record.odometerKm - a.record.odometerKm;
    });
  }, [activeVehicle]);

  const restoreStats = useMemo(
    () => (pendingRestore ? countRestoreStats(pendingRestore) : null),
    [pendingRestore],
  );

  function handleExportPlainJson() {
    setExportError(null);
    setExportNotice(null);
    if (vehicles.length === 0) {
      setExportError('Add at least one vehicle before exporting a garage backup.');
      return;
    }
    try {
      const envelope = exportBackupPayload(currentSnapshot);
      const fileName = `torqrix-garage-backup-${getDateStamp()}.json`;
      triggerJsonDownload(envelope, fileName);
      setExportNotice(`Exported plain JSON backup (${fileName}).`);
    } catch (error) {
      setExportError(
        error instanceof Error ? error.message : 'Unable to export JSON backup.',
      );
    }
  }

  async function handleExportEncrypted(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setExportError(null);
    setExportNotice(null);

    if (vehicles.length === 0) {
      setExportError('Add at least one vehicle before exporting a garage backup.');
      return;
    }
    if (exportPassword.trim().length < 4) {
      setExportError('Use a password of at least 4 characters for encrypted backups.');
      return;
    }
    if (exportPassword !== exportPasswordConfirm) {
      setExportError('Passwords do not match.');
      return;
    }

    setExportBusy(true);
    try {
      const encrypted = await encryptBackupPayload(currentSnapshot, exportPassword);
      const fileName = `torqrix-encrypted-backup-${getDateStamp()}.json`;
      triggerJsonDownload(encrypted, fileName);
      setExportPassword('');
      setExportPasswordConfirm('');
      setExportNotice(`Exported AES-256 encrypted backup (${fileName}).`);
    } catch (error) {
      setExportError(
        error instanceof Error
          ? error.message
          : 'Unable to create encrypted backup.',
      );
    } finally {
      setExportBusy(false);
    }
  }

  async function handleImportFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;

    setImportError(null);
    setImportNotice(null);
    setPendingEncrypted(null);
    setPendingRestore(null);
    setUnlockPassword('');
    setPendingFileName(file.name);

    try {
      if (file.size > MAX_BACKUP_IMPORT_BYTES) {
        setImportError('Backup file exceeds the 10 MB import size limit.');
        return;
      }

      const text = await file.text();
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(text);
      } catch {
        setImportError('Selected file is not valid JSON.');
        return;
      }

      if (isEncryptedBackupPayload(parsedJson)) {
        setPendingEncrypted(parsedJson);
        return;
      }

      const restored = parsePlainBackupPayload(parsedJson);
      setPendingRestore(restored);
    } catch (error) {
      setImportError(
        error instanceof Error
          ? error.message
          : 'Unable to read or validate backup file.',
      );
    } finally {
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  }

  async function handleUnlockEncrypted(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pendingEncrypted) return;

    setImportError(null);
    setUnlockBusy(true);
    try {
      const decrypted = await decryptBackupPayload(pendingEncrypted, unlockPassword);
      setPendingRestore(decrypted);
      setPendingEncrypted(null);
      setUnlockPassword('');
    } catch (error) {
      setImportError(
        error instanceof Error
          ? error.message
          : 'Wrong password or corrupted encrypted backup.',
      );
    } finally {
      setUnlockBusy(false);
    }
  }

  function handleConfirmRestore() {
    if (!pendingRestore || !restoreStats) return;
    replaceGarageState(pendingRestore);
    setImportNotice(
      `Restored ${restoreStats.vehicleCount} vehicle(s), ${restoreStats.partCount} tracked parts, and ${restoreStats.serviceCount} service records.`,
    );
    setPendingRestore(null);
    setPendingEncrypted(null);
    setPendingFileName('');
  }

  function handleCancelPendingRestore() {
    setPendingRestore(null);
    setPendingEncrypted(null);
    setUnlockPassword('');
    setPendingFileName('');
    setImportError(null);
  }

  function handleExportServiceCsv() {
    if (!activeVehicle) return;
    const csv = exportServiceHistoryCsv(activeVehicle);
    triggerCsvDownload(csv, `torqrix-service-log-${getDateStamp()}.csv`);
  }

  const isBackupMode = mode === 'backup';

  return (
    <div
      className="model-modal-backdrop backup-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={isBackupMode ? 'Garage Backup and Restore' : 'Vehicle Service History Report'}
      onClick={onClose}
    >
      <div
        className={`backup-modal ${isBackupMode ? '' : 'backup-modal--report'}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="model-modal-header no-print">
          <div className="model-modal-title-group">
            <h2 className="model-modal-title">
              {isBackupMode ? (
                <>
                  <Shield size={18} aria-hidden="true" />
                  Garage Backup &amp; Restore
                </>
              ) : (
                <>
                  <FileText size={18} aria-hidden="true" />
                  Service History Report
                </>
              )}
            </h2>
            <p className="model-modal-subtitle">
              {isBackupMode
                ? 'Export portable JSON or AES-256 password-encrypted backups, or restore an existing garage file.'
                : 'Print-ready vehicle maintenance dossier with health flags, spend totals, and chronological service logs.'}
            </p>
          </div>
          <div className="backup-header-actions">
            {!isBackupMode && activeVehicle && (
              <>
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={handleExportServiceCsv}
                >
                  <Download size={15} aria-hidden="true" />
                  <span>Export CSV</span>
                </button>
                <button
                  type="button"
                  className="primary-btn"
                  onClick={() => window.print()}
                >
                  <Printer size={15} aria-hidden="true" />
                  <span>Print / Save PDF</span>
                </button>
              </>
            )}
            <button
              type="button"
              className="inspector-close-btn"
              onClick={onClose}
              aria-label="Close modal"
              title="Close (Esc)"
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="model-modal-body">
          {isBackupMode ? (
            <>
              <div className="backup-scope-note">
                <AlertCircle size={15} aria-hidden="true" />
                <span>
                  JSON and encrypted backups include all garage vehicles, parts,
                  vendor links, mechanic intervals, and service history. Receipt
                  photos and custom .GLB 3D files stay local on this device in
                  IndexedDB.
                </span>
              </div>

              {/* Section 1: Export Plain JSON */}
              <section className="model-section" aria-label="Plain JSON export">
                <div className="model-section-head">
                  <h3 className="model-section-title">
                    <Download size={15} aria-hidden="true" />
                    1. Export Plain JSON Backup
                  </h3>
                  <span className="model-hint-badge">
                    {vehicles.length} vehicle{vehicles.length === 1 ? '' : 's'}
                  </span>
                </div>
                <div className="model-procedural-row">
                  <p className="model-section-copy">
                    Download a human-readable .json archive of your current garage
                    for archiving or transferring to another browser.
                  </p>
                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={handleExportPlainJson}
                    disabled={vehicles.length === 0}
                  >
                    <Download size={14} aria-hidden="true" />
                    Export JSON
                  </button>
                </div>
              </section>

              {/* Section 2: Export Password-Encrypted Backup */}
              <section className="model-section" aria-label="Encrypted backup export">
                <div className="model-section-head">
                  <h3 className="model-section-title">
                    <Lock size={15} aria-hidden="true" />
                    2. Export Encrypted Backup (AES-GCM 256)
                  </h3>
                  <span className="model-hint-badge">PBKDF2 · 100k SHA-256</span>
                </div>

                <form className="inspector-form" onSubmit={handleExportEncrypted}>
                  <div className="form-grid-2">
                    <label className="field-group">
                      <span className="field-label">Encryption Password</span>
                      <input
                        className="field-input"
                        type="password"
                        autoComplete="new-password"
                        placeholder="Enter passphrase"
                        value={exportPassword}
                        onChange={(e) => {
                          setExportPassword(e.target.value);
                          setExportError(null);
                        }}
                      />
                    </label>

                    <label className="field-group">
                      <span className="field-label">Confirm Password</span>
                      <input
                        className="field-input"
                        type="password"
                        autoComplete="new-password"
                        placeholder="Re-enter passphrase"
                        value={exportPasswordConfirm}
                        onChange={(e) => {
                          setExportPasswordConfirm(e.target.value);
                          setExportError(null);
                        }}
                      />
                    </label>
                  </div>

                  <div className="inspector-form-footer">
                    <button
                      type="submit"
                      className="primary-btn"
                      disabled={exportBusy || vehicles.length === 0}
                    >
                      <Lock size={14} aria-hidden="true" />
                      <span>
                        {exportBusy ? 'Encrypting...' : 'Export Encrypted Backup'}
                      </span>
                    </button>
                  </div>
                </form>

                {exportError && (
                  <p className="inline-feedback inline-feedback--error" role="alert">
                    <AlertCircle size={14} aria-hidden="true" />
                    {exportError}
                  </p>
                )}

                {exportNotice && (
                  <p className="inline-feedback inline-feedback--ok" role="status">
                    <CheckCircle2 size={14} aria-hidden="true" />
                    {exportNotice}
                  </p>
                )}
              </section>

              {/* Section 3: Import & Restore */}
              <section className="model-section" aria-label="Import garage backup">
                <div className="model-section-head">
                  <h3 className="model-section-title">
                    <Upload size={15} aria-hidden="true" />
                    3. Import &amp; Restore Backup
                  </h3>
                  <span className="model-hint-badge">Max 10 MB · .json</span>
                </div>

                <div className="backup-import-row">
                  <input
                    ref={fileInputRef}
                    id="torqrix-backup-file-input"
                    className="receipt-file-input"
                    type="file"
                    accept=".json,application/json"
                    onChange={handleImportFileChange}
                  />
                  <label htmlFor="torqrix-backup-file-input" className="secondary-btn">
                    <Upload size={14} aria-hidden="true" />
                    <span>Select Backup .json File</span>
                  </label>
                  {pendingFileName && (
                    <span className="inspector-muted-hint">
                      Loaded: {pendingFileName}
                    </span>
                  )}
                </div>

                {pendingEncrypted && (
                  <form
                    className="backup-stage-card"
                    onSubmit={handleUnlockEncrypted}
                  >
                    <div className="backup-stage-head">
                      <Unlock size={15} aria-hidden="true" />
                      <strong>Encrypted backup detected — enter password to unlock</strong>
                    </div>
                    <div className="sketchfab-search-bar">
                      <input
                        className="field-input"
                        type="password"
                        autoComplete="current-password"
                        placeholder="Backup decryption password"
                        value={unlockPassword}
                        onChange={(e) => {
                          setUnlockPassword(e.target.value);
                          setImportError(null);
                        }}
                        autoFocus
                      />
                      <button
                        type="submit"
                        className="primary-btn"
                        disabled={unlockBusy}
                      >
                        {unlockBusy ? 'Decrypting...' : 'Unlock'}
                      </button>
                      <button
                        type="button"
                        className="ghost-cancel-btn"
                        onClick={handleCancelPendingRestore}
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}

                {pendingRestore && restoreStats && (
                  <div className="backup-stage-card" role="region" aria-label="Pre-restore summary">
                    <div className="backup-stage-head">
                      <CheckCircle2 size={15} aria-hidden="true" />
                      <strong>Backup Verified — Ready to Restore</strong>
                    </div>
                    <p className="model-section-copy">
                      Found <strong>{restoreStats.vehicleCount}</strong> vehicle(s),{' '}
                      <strong>{restoreStats.partCount}</strong> tracked parts, and{' '}
                      <strong>{restoreStats.serviceCount}</strong> service record(s):{' '}
                      {pendingRestore.vehicles.map((v) => v.displayName).join(', ')}.
                    </p>
                    <p className="inspector-muted-hint">
                      Confirming will replace your current in-browser garage vehicle
                      list with this backup snapshot.
                    </p>
                    <div className="inline-confirm-row">
                      <button
                        type="button"
                        className="primary-btn"
                        onClick={handleConfirmRestore}
                      >
                        Confirm Restore
                      </button>
                      <button
                        type="button"
                        className="ghost-cancel-btn"
                        onClick={handleCancelPendingRestore}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                {importError && (
                  <p className="inline-feedback inline-feedback--error" role="alert">
                    <AlertCircle size={14} aria-hidden="true" />
                    {importError}
                  </p>
                )}

                {importNotice && (
                  <p className="inline-feedback inline-feedback--ok" role="status">
                    <CheckCircle2 size={14} aria-hidden="true" />
                    {importNotice}
                  </p>
                )}
              </section>
            </>
          ) : !activeVehicle || !reportSummary ? (
            <p className="inspector-empty-state">
              Add or select a vehicle in your garage to generate a print-ready
              Service History Report.
            </p>
          ) : (
            <article className="report-sheet" aria-label="Printable vehicle service dossier">
              <header className="report-sheet-header">
                <div>
                  <span className="report-kicker">
                    Torqrix · Vehicle Maintenance Dossier
                  </span>
                  <h2 className="report-vehicle-title">
                    {activeVehicle.displayName}
                  </h2>
                  <p className="report-vehicle-sub">
                    {activeVehicle.year} {activeVehicle.make} {activeVehicle.model}
                    {' · '}
                    {activeVehicle.archetype.toUpperCase()}
                    {' · '}
                    Odometer: {activeVehicle.odometerKm.toLocaleString()} km
                    {' · '}
                    {activeVehicle.dimensions.lengthM.toFixed(2)} ×{' '}
                    {activeVehicle.dimensions.widthM.toFixed(2)} ×{' '}
                    {activeVehicle.dimensions.heightM.toFixed(2)} m
                  </p>
                </div>
                <div className="report-meta-right">
                  <span>Generated {formatDisplayDate(new Date().toISOString())}</span>
                  {reportSummary.lastServiceDate && (
                    <span>
                      Last Service: {formatDisplayDate(reportSummary.lastServiceDate)}
                    </span>
                  )}
                </div>
              </header>

              <section className="report-kpi-grid" aria-label="Health and spend summary">
                <div className="report-kpi-tile">
                  <span className="report-kpi-label">Tracked Parts</span>
                  <strong className="report-kpi-value">{reportSummary.totalParts}</strong>
                </div>
                <div className="report-kpi-tile">
                  <span className="report-kpi-label">Overdue</span>
                  <strong className="report-kpi-value">{reportSummary.overdueCount}</strong>
                </div>
                <div className="report-kpi-tile">
                  <span className="report-kpi-label">Due Soon</span>
                  <strong className="report-kpi-value">{reportSummary.dueSoonCount}</strong>
                </div>
                <div className="report-kpi-tile">
                  <span className="report-kpi-label">Replaced</span>
                  <strong className="report-kpi-value">{reportSummary.replacedCount}</strong>
                </div>
                <div className="report-kpi-tile">
                  <span className="report-kpi-label">Service Events</span>
                  <strong className="report-kpi-value">
                    {reportSummary.totalServiceRecords}
                  </strong>
                </div>
                <div className="report-kpi-tile">
                  <span className="report-kpi-label">Total Spend</span>
                  <strong className="report-kpi-value">
                    {reportSummary.spendByCurrency.BDT === 0 &&
                    reportSummary.spendByCurrency.USD === 0
                      ? formatCurrency(0, activeVehicle.currency)
                      : [
                          reportSummary.spendByCurrency.BDT > 0
                            ? formatCurrency(reportSummary.spendByCurrency.BDT, 'BDT')
                            : null,
                          reportSummary.spendByCurrency.USD > 0
                            ? formatCurrency(reportSummary.spendByCurrency.USD, 'USD')
                            : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                  </strong>
                </div>
              </section>

              <section className="report-section" aria-label="Attention and due parts">
                <h3 className="report-section-heading">
                  Attention, Overdue &amp; Due-Soon Parts ({reportFlaggedParts.length})
                </h3>
                {reportFlaggedParts.length === 0 ? (
                  <p className="report-empty-note">
                    All {reportSummary.totalParts} tracked parts are currently healthy
                    and within their recorded service intervals.
                  </p>
                ) : (
                  <div className="report-table-wrap">
                    <table className="report-table">
                      <thead>
                        <tr>
                          <th>Part</th>
                          <th>Zone</th>
                          <th>Status</th>
                          <th>Interval Status</th>
                          <th>Vendor &amp; Last Price</th>
                        </tr>
                      </thead>
                      <tbody>
                        {reportFlaggedParts.map(({ part, health }) => {
                          const statusText = health.isOverdue
                            ? 'Overdue'
                            : health.effectiveStatus === 'attention'
                              ? 'Attention'
                              : health.effectiveStatus === 'repairing'
                                ? 'Repairing'
                                : 'Due Soon';
                          const intervalParts: string[] = [];
                          if (health.kmRemaining !== null) {
                            intervalParts.push(
                              health.kmRemaining <= 0
                                ? `${Math.abs(health.kmRemaining).toLocaleString()} km overdue`
                                : `${health.kmRemaining.toLocaleString()} km left`,
                            );
                          }
                          if (health.daysRemaining !== null) {
                            intervalParts.push(
                              health.daysRemaining <= 0
                                ? `${Math.abs(health.daysRemaining)} d overdue`
                                : `${health.daysRemaining} d left`,
                            );
                          }
                          return (
                            <tr key={part.id}>
                              <td>
                                <strong>{part.name}</strong>
                                {part.brand && (
                                  <div className="report-cell-sub">{part.brand}</div>
                                )}
                              </td>
                              <td>{part.zone}</td>
                              <td>{statusText}</td>
                              <td>{intervalParts.join(' · ') || 'Manual flag'}</td>
                              <td>
                                {part.vendor?.storeName ? (
                                  <>
                                    <div>{part.vendor.storeName}</div>
                                    <div className="report-cell-sub">
                                      {formatCurrency(
                                        part.vendor.lastPrice,
                                        part.vendor.currency,
                                      )}
                                    </div>
                                  </>
                                ) : (
                                  '—'
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <section className="report-section" aria-label="Full chronological service history">
                <h3 className="report-section-heading">
                  Chronological Service History ({reportTimeline.length})
                </h3>
                {reportTimeline.length === 0 ? (
                  <p className="report-empty-note">
                    No maintenance or replacement events have been logged for this
                    vehicle yet.
                  </p>
                ) : (
                  <div className="report-table-wrap">
                    <table className="report-table">
                      <thead>
                        <tr>
                          <th>Date</th>
                          <th>Part</th>
                          <th>Action</th>
                          <th>Odometer</th>
                          <th>Cost</th>
                          <th>Workshop / Vendor &amp; Notes</th>
                        </tr>
                      </thead>
                      <tbody>
                        {reportTimeline.map(({ partName, record }) => (
                          <tr key={record.id}>
                            <td>{formatDisplayDate(record.date)}</td>
                            <td>
                              <strong>{partName}</strong>
                            </td>
                            <td className="report-action-cell">{record.action}</td>
                            <td>{record.odometerKm.toLocaleString()} km</td>
                            <td>{formatCurrency(record.cost, record.currency)}</td>
                            <td>
                              {[
                                record.workshopName,
                                record.mechanicName,
                                record.vendorName,
                              ]
                                .filter(Boolean)
                                .join(' · ') || '—'}
                              {record.notes && (
                                <div className="report-cell-sub">{record.notes}</div>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </article>
          )}
        </div>
      </div>
    </div>
  );
}
