// Shared shell controls (Lane B visual system): the Apple-style AI
// Demo/Local switch and the save-status disk icon. Styles live in
// shell.css under the w- prefix; every surface (top bar, right rail
// composer, Settings) renders these so the switch looks and behaves
// identically everywhere. On = Local (nothing leaves the machine),
// off = Demo (cloud endpoint, synthetic data only).
import { Check, FlaskConical, HardDrive, TriangleAlert } from 'lucide-react';
import type { AiMode } from './ai';

/**
 * Resident synthetic label (patrol 1132): vault-derived, shown in the
 * top bar on every screen whenever the open vault is the synthetic
 * demo case — the submission draft promises the demo is labelled on
 * screen. A real vault renders nothing, never a mislabel.
 */
export function SyntheticCapsule({ synthetic }: { synthetic: boolean }) {
  if (!synthetic) return null;
  return (
    <span
      className="whoop-synthetic-capsule"
      role="status"
      aria-label="Synthetic demo data"
      title="Synthetic demo data — invented case, CC BY 4.0"
    >
      <FlaskConical size={12} aria-hidden />
      Synthetic
    </span>
  );
}

export function AiModeSwitch({
  mode,
  onToggle,
  compact = false,
  localityLabel,
}: {
  mode: AiMode;
  onToggle: () => void;
  /** hide the Demo/Local words, keep the switch (narrow top bar) */
  compact?: boolean;
  /** endpoint-derived locality (policy 4): the mode name alone must
   *  never promise local/remote — callers pass providerLocalityLabel */
  localityLabel?: string;
}) {
  const local = mode === 'local';
  return (
    <span className={`w-ai-switch${compact ? ' compact' : ''}`}>
      {!compact && <span className={`w-ai-switch-label${local ? '' : ' on'}`}>Demo</span>}
      <button
        type="button"
        role="switch"
        aria-checked={local}
        aria-label={`AI mode ${local ? 'Local' : 'Demo'}${localityLabel ? `, ${localityLabel}` : ''}, switch to ${local ? 'Demo' : 'Local'}`}
        title={
          localityLabel
            ? `${local ? 'Local' : 'Demo'} · ${localityLabel}`
            : local
              ? 'Local · Ollama on this machine, nothing leaves it'
              : 'Demo · cloud endpoint, synthetic data only'
        }
        className={`w-switch${local ? ' on' : ''}`}
        onClick={onToggle}
      >
        <span className="w-switch-knob" aria-hidden />
      </button>
      {!compact && <span className={`w-ai-switch-label${local ? ' on' : ''}`}>Local</span>}
    </span>
  );
}

/** Save state as a disk icon: check badge when saved, pulsing while
 *  saving, warning badge on error. The words live in the tooltip and
 *  the aria-label, not on screen. */
export function SaveStatusIcon({ state }: { state: string }) {
  const label =
    state === 'saved'
      ? 'Saved'
      : state === 'error'
        ? 'Save failed — retrying'
        : state === 'pending'
          ? 'Unsaved changes'
          : 'Saving…';
  return (
    <span
      className={`w-save-status is-${state}`}
      role="status"
      aria-label={`Save status ${state}`}
      title={label}
    >
      <HardDrive size={16} aria-hidden />
      {state === 'saved' && (
        <span className="w-save-badge ok" aria-hidden>
          <Check size={9} strokeWidth={3.5} />
        </span>
      )}
      {state === 'pending' && <span className="w-save-badge pending" aria-hidden />}
      {state === 'error' && (
        <span className="w-save-badge bad" aria-hidden>
          <TriangleAlert size={9} strokeWidth={3} />
        </span>
      )}
    </span>
  );
}
