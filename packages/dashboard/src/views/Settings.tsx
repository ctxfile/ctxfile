import { formatDuration } from "../lib/format";
import type { CapabilityName, CapabilityStatus, DashboardState } from "../lib/types";
import type { ViewId } from "../lib/views";
import { AllowSettings } from "../components/AllowSettings";
import { Icon, type IconName } from "../components/Icon";
import { StatusPill, type PillStatus } from "../components/StatusPill";

export interface SettingsProps {
  state: DashboardState;
  onNavigate: (view: ViewId) => void;
  onSettingsAllowed: () => void;
  onServerGone: () => void;
}

const FEATURES: { name: CapabilityName; label: string; icon: IconName; view?: ViewId }[] = [
  { name: "sessions", label: "Sessions", icon: "sessions", view: "sessions" },
  { name: "memory", label: "Agent memory", icon: "memory", view: "memory" },
  { name: "playbooks", label: "Playbooks", icon: "playbooks", view: "playbooks" },
  { name: "consult", label: "Consult", icon: "consult", view: "consult" },
  { name: "voice", label: "Voice notes", icon: "cpu" },
];

const STATUS: Record<CapabilityStatus, { pill: PillStatus; label: string }> = {
  ready: { pill: "ok", label: "ready" },
  off: { pill: "pending", label: "off" },
  missing: { pill: "pending", label: "needs setup" },
  needs_ok: { pill: "running", label: "needs your OK" },
};

export function Settings({ state, onNavigate, onSettingsAllowed, onServerGone }: SettingsProps) {
  const { config, capabilities, permissions } = state;
  const { notion, ollama, consult, telemetry } = config;
  const models = consult.providers.filter(({ remote }) => remote);
  /** What the project's settings name is used only once the user said yes. */
  const allowed = permissions.settings?.allowed ?? true;

  const remoteOptIns: { label: string; detail: string; icon: IconName }[] = !allowed
    ? []
    : [
        ...(notion.configured ? [{ label: "Notion", detail: `${notion.pageCount} page${notion.pageCount === 1 ? "" : "s"}`, icon: "notion" as const }] : []),
        ...(ollama.summarize && ollama.remote ? [{ label: "Ollama summarize", detail: `${ollama.model ?? "default model"} @ ${ollama.baseUrl}`, icon: "cpu" as const }] : []),
        ...(models.length > 0 ? [{ label: "Consult providers", detail: models.map(({ type }) => type).join(", "), icon: "consult" as const }] : []),
        ...(telemetry.enabled ? [{ label: "Telemetry", detail: "anonymous, opt-in", icon: "globe" as const }] : []),
      ];

  return (
    <div className="view">
      <header className="view-header">
        <div>
          <h1>Settings</h1>
          <p className="view-sub">What works here, how it is configured, and what may leave this computer.</p>
        </div>
        <span className="chip mono">ctxfile v{state.version}</span>
      </header>

      <section
        className={`panel network-hero${remoteOptIns.length > 0 ? " network-hero-active" : ""}`}
        aria-label="Network activity"
      >
        <div className="network-hero-gauge">
          <div className="network-hero-count num">{remoteOptIns.length}</div>
          <div className="network-hero-unit">remote opt-in{remoteOptIns.length === 1 ? "" : "s"}</div>
        </div>
        <div className="network-hero-text">
          <div className="network-hero-title">
            <Icon name={remoteOptIns.length === 0 ? "shield" : "network"} size={16} />
            {remoteOptIns.length === 0 ? "Fully local" : "Network calls enabled"}
          </div>
          {remoteOptIns.length === 0 ? (
            <div className="network-hero-sub">Nothing leaves this machine. Every connector that would call out is off until you turn it on.</div>
          ) : (
            <ul className="network-hero-list">
              {remoteOptIns.map((item) => (
                <li key={item.label}>
                  <Icon name={item.icon} size={13} />
                  <strong>{item.label}</strong>
                  <span>{item.detail}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {permissions.settings !== null && !permissions.settings.allowed && (
        <AllowSettings request={permissions.settings} onAllowed={onSettingsAllowed} onServerGone={onServerGone} />
      )}

      {permissions.settings?.restart && (
        <div className="banner banner-warn" role="status">
          <Icon name="refresh" size={15} />
          <span>Restart ctxfile, here and in your AI tools, so that it uses the data folder you allowed.</span>
        </div>
      )}

      <div className="settings-grid">
        <section className="panel">
          <div className="panel-title">
            <span className="git-col-title">
              <Icon name="settings" size={13} />
              Configuration
            </span>
          </div>
          <dl className="kv">
            <KV k="root" v={state.root} mono />
            <KV k="tokenBudget" v={`${config.tokenBudget.toLocaleString()} tokens`} />
            <KV k="maxFileTokens" v={`${config.maxFileTokens.toLocaleString()} tokens per file`} />
            <KV k="cacheMaxAge" v={`${formatDuration(config.cacheMaxAgeMs)} (${config.cacheMaxAgeMs.toLocaleString()} ms)`} />
            <KV k="include" v={config.include.length > 0 ? config.include : "(defaults)"} mono />
            <KV k="exclude" v={config.exclude.length > 0 ? config.exclude : "(defaults)"} mono />
          </dl>
        </section>

        <section className="panel">
          <div className="panel-title">
            <span className="git-col-title">
              <Icon name="network" size={13} />
              Connectors
            </span>
          </div>
          <div className="setting-list">
            <SettingRow
              icon="notion"
              name="Notion"
              on={config.notion.configured}
              detail={config.notion.configured ? `${config.notion.pageCount} pages` : "not configured"}
            />
            <SettingRow
              icon="cpu"
              name="Ollama summarize"
              on={config.ollama.summarize}
              detail={config.ollama.summarize ? `${config.ollama.model ?? "default model"} @ ${config.ollama.baseUrl}` : "off"}
            />
          </div>
        </section>

        <section className="panel features-panel" aria-label="Features">
          <div className="panel-title">
            <span className="git-col-title">
              <Icon name="sparkle" size={13} />
              Features
            </span>
          </div>
          <div className="feature-grid">
            {FEATURES.map(({ name, label, icon, view }) => {
              const { status, detail } = capabilities[name];
              const tile = (
                <>
                  <span className="feature-tile-icon">
                    <Icon name={status === "ready" ? "check" : icon} size={14} />
                  </span>
                  <span className="feature-tile-text">
                    <span className="feature-tile-name">{label}</span>
                    <span className="feature-tile-blurb">{detail}</span>
                  </span>
                  <StatusPill status={STATUS[status].pill} label={STATUS[status].label} />
                </>
              );
              const className = `feature-tile${status === "ready" ? " is-on" : ""}`;
              return view === undefined ? (
                <div key={name} className={className}>
                  {tile}
                </div>
              ) : (
                <button key={name} type="button" className={className} onClick={() => onNavigate(view)}>
                  {tile}
                </button>
              );
            })}
          </div>
        </section>

        <section className="panel">
          <div className="panel-title">
            <span className="git-col-title">
              <Icon name="shield" size={13} />
              Privacy
            </span>
          </div>
          <div className="setting-list">
            <SettingRow
              icon="globe"
              name="Telemetry"
              on={config.telemetry.enabled}
              detail={config.telemetry.enabled ? "enabled (opt-in)" : "off (default)"}
            />
            <SettingRow icon="shield" name="Redaction" on detail="everything ingested passes redactContent()" />
            <SettingRow icon="eye-off" name="Denied paths" on detail=".env*, keys, credentials (never read)" />
          </div>
        </section>
      </div>
    </div>
  );
}

function KV({ k, v, mono = false }: { k: string; v: string | string[]; mono?: boolean }) {
  return (
    <div className="kv-row">
      <dt>{k}</dt>
      <dd className={mono ? "mono" : undefined}>
        {Array.isArray(v) ? (
          <span className="kv-tags">
            {v.map((item) => (
              <span key={item} className="chip mono">
                {item}
              </span>
            ))}
          </span>
        ) : (
          v
        )}
      </dd>
    </div>
  );
}

function SettingRow({ icon, name, on, detail }: { icon: IconName; name: string; on: boolean; detail: string }) {
  return (
    <div className="setting-row" data-status={on ? "ok" : "pending"}>
      <span className="setting-icon" aria-hidden="true">
        <Icon name={icon} size={14} />
      </span>
      <span className="setting-main">
        <span className="setting-name">{name}</span>
        <span className="setting-detail">{detail}</span>
      </span>
      <StatusPill status={on ? "ok" : "pending"} label={on ? "on" : "off"} />
    </div>
  );
}
