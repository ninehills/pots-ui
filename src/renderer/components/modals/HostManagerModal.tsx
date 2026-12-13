import { useEffect, useId, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Database,
  FolderPlus,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  Server,
  Terminal,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import type {
  AppRuntimeConfig,
  Bot,
  Host,
  SshCandidateHost,
  SshConnectionInput,
  SshTestResult,
} from '../../types/pots';
import { formatErrorMessage, formatTimeHms } from '../../utils/format';
import { resolveHostCollectionPresentation } from '../../utils/hostCollection';

interface HostManagerModalProps {
  readonly open: boolean;
  readonly hosts: readonly Host[];
  readonly bots: readonly Bot[];
  readonly sshCandidates: readonly SshCandidateHost[];
  readonly runtimeConfig: AppRuntimeConfig | null;
  readonly scanningHostIds: ReadonlySet<string>;
  readonly restartingGatewayHostIds: ReadonlySet<string>;
  readonly onClose: () => void;
  readonly onUpdateLocalPotsHomes: (homes: readonly string[]) => Promise<void>;
  readonly onScanHost: (hostId: string) => void;
  readonly onRequestRestartGateway: (hostId: string) => void;
  readonly onRequestRemoveHost: (hostId: string) => void;
  readonly onTestSshConnection: (input: SshConnectionInput) => Promise<SshTestResult>;
  readonly onAddSshHost: (input: SshConnectionInput) => Promise<void>;
}

const READ_ONLY_LOCK_TOOLTIP = '当前实例处于只读锁定模式（POTS_UI_READ_ONLY=1）';

const DEFAULT_FORM: SshConnectionInput = {
  alias: '',
  host: '',
  port: 22,
  user: 'ops',
  authMethod: 'ssh-agent',
  identityFile: '~/.ssh/id_ed25519',
  potsHome: '~/.pots',
  fromSshConfig: false,
};

function isSshAuthMethod(value: string): value is SshConnectionInput['authMethod'] {
  return value === 'ssh-agent' || value === 'identity-file';
}

export function HostManagerModal({
  open,
  hosts,
  bots,
  sshCandidates,
  runtimeConfig,
  scanningHostIds,
  restartingGatewayHostIds,
  onClose,
  onUpdateLocalPotsHomes,
  onScanHost,
  onRequestRestartGateway,
  onRequestRemoveHost,
  onTestSshConnection,
  onAddSshHost,
}: HostManagerModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const testFeedbackFooterRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();

  const [entryMode, setEntryMode] = useState<'ssh-config' | 'manual'>('ssh-config');
  const [form, setForm] = useState<SshConnectionInput>(DEFAULT_FORM);
  const [testing, setTesting] = useState(false);
  const [adding, setAdding] = useState(false);
  const [testResult, setTestResult] = useState<SshTestResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [testingExistingHostId, setTestingExistingHostId] = useState<string | null>(null);
  const [existingHostLatencyNote, setExistingHostLatencyNote] = useState<
    Readonly<Record<string, string>>
  >({});

  const [newHomePath, setNewHomePath] = useState('');
  const [savingConfig, setSavingConfig] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    if (!testResult && !testError) return;
    testFeedbackFooterRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [testResult, testError]);

  if (!open) return null;

  const isReadOnly = runtimeConfig?.readOnly === true;
  const configuredLocalHomes =
    runtimeConfig && runtimeConfig.localPotsHomes.length > 0
      ? runtimeConfig.localPotsHomes
      : ['~/.pots'];
  const effectiveLocalHomes = runtimeConfig?.effectiveLocalHomes ?? [];

  const handleAddLocalHome = async () => {
    if (isReadOnly) return;
    const trimmed = newHomePath.trim();
    if (!trimmed || savingConfig) return;
    if (configuredLocalHomes.includes(trimmed)) {
      setNewHomePath('');
      return;
    }
    setSavingConfig(true);
    try {
      await onUpdateLocalPotsHomes([...configuredLocalHomes, trimmed]);
      setNewHomePath('');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleRemoveLocalHome = async (targetPath: string) => {
    if (isReadOnly || savingConfig) return;
    const remaining = configuredLocalHomes.filter((p) => p !== targetPath);
    setSavingConfig(true);
    try {
      await onUpdateLocalPotsHomes(remaining.length > 0 ? remaining : ['~/.pots']);
    } finally {
      setSavingConfig(false);
    }
  };

  const handlePickCandidate = (candidate: SshCandidateHost) => {
    if (isReadOnly) return;
    setForm({
      alias: candidate.alias,
      host: candidate.host,
      port: candidate.port,
      user: candidate.user,
      authMethod: candidate.authMethod,
      identityFile: candidate.identityFile ?? '~/.ssh/id_ed25519',
      potsHome: candidate.potsHome,
      fromSshConfig: true,
    });
    setTestResult(null);
    setTestError(null);
  };

  const canTest =
    form.alias.trim().length > 0 && form.host.trim().length > 0 && form.user.trim().length > 0;

  const handleRunTest = async () => {
    if (isReadOnly || !canTest || testing) return;
    setTesting(true);
    setTestResult(null);
    setTestError(null);
    try {
      const res = await onTestSshConnection(form);
      setTestResult(res);
    } catch (err: unknown) {
      setTestError(formatErrorMessage(err));
    } finally {
      setTesting(false);
    }
  };

  const handleConfirmAdd = async () => {
    if (isReadOnly || !testResult?.ok || adding) return;
    setAdding(true);
    setTestError(null);
    try {
      await onAddSshHost(form);
      setForm(DEFAULT_FORM);
      setTestResult(null);
      onClose();
    } catch (err: unknown) {
      setTestError(formatErrorMessage(err));
    } finally {
      setAdding(false);
    }
  };

  const handleTestExisting = async (host: Host) => {
    if (isReadOnly || !host.sshConfig) return;
    setTestingExistingHostId(host.id);
    try {
      const res = await onTestSshConnection({
        alias: host.alias,
        host: host.sshConfig.host,
        port: host.sshConfig.port,
        user: host.sshConfig.user,
        authMethod: host.sshConfig.authMethod,
        identityFile: host.sshConfig.identityFile,
        potsHome: host.potsHome,
        fromSshConfig: host.sshConfig.fromSshConfig,
      });
      setExistingHostLatencyNote((prev) => ({
        ...prev,
        [host.id]: res.ok
          ? `SSH 连通 (${res.latencyMs}ms · Gateway PID ${host.gateway.pid ?? res.gatewayPid})`
          : `探测失败：${res.steps.find((s) => s.status === 'error')?.detail ?? '未知错误'}`,
      }));
    } catch (err: unknown) {
      setExistingHostLatencyNote((prev) => ({
        ...prev,
        [host.id]: `探测异常：${formatErrorMessage(err)}`,
      }));
    } finally {
      setTestingExistingHostId(null);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="pots-dialog w-[820px] max-w-[calc(100vw-32px)]"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClose={() => {
        if (open) {
          onClose();
        }
      }}
    >
      <div className="flex flex-col max-h-[calc(100vh-56px)]">
        <header
          className="px-5 py-3.5 flex items-center justify-between gap-2 shrink-0"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderBottom: '1px solid var(--border-subtle)',
          }}
        >
          <div className="flex items-center gap-2">
            <Server size={16} style={{ color: 'var(--accent-primary)' }} />
            <h1 id={titleId} className="m-0 text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              主机接入与受限宿主运维管理
            </h1>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 cursor-pointer hover:opacity-80"
            style={{ color: 'var(--text-secondary)' }}
            aria-label="关闭主机管理弹窗"
          >
            <X size={16} />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {isReadOnly && (
            <div
              data-testid="host-manager-readonly-banner"
              className="rounded-lg px-3.5 py-2.5 flex items-start gap-2 text-xs leading-5"
              style={{
                backgroundColor: 'var(--status-waiting-bg)',
                border: '1px solid var(--status-waiting)',
                color: 'var(--status-waiting)',
              }}
            >
              <Lock size={14} className="shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                当前控制台处于只读锁定模式（POTS_UI_READ_ONLY=1）：已禁用本地路径变更、SSH
                连接测试、添加/移除 SSH 主机与重启 Gateway，保留只读重新扫描能力。
              </span>
            </div>
          )}

          <section
            className="rounded-lg p-4 space-y-3"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-default)',
            }}
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                <Database size={14} style={{ color: 'var(--accent-primary)' }} />
                本地 $POTS_HOME 扫描路径管理
              </div>
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                实时只读扫描本机与 SSH 远端集群
              </span>
            </div>

            <div className="space-y-1.5">
              <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                本机扫描路径列表（增删路径后将立即触发重新扫描，严禁触碰 secrets 明文）：
              </div>
              <div className="space-y-1.5">
                {configuredLocalHomes.map((homePath) => {
                  const probe = effectiveLocalHomes.find(
                    (item) => item.potsHome === homePath || item.displayPath === homePath,
                  );
                  return (
                    <div
                      key={homePath}
                      className="rounded-md px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs font-mono-tech"
                      style={{
                        backgroundColor: 'var(--bg-surface-subtle)',
                        border: '1px solid var(--border-subtle)',
                      }}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-semibold ellipsis-line" style={{ color: 'var(--text-primary)' }}>
                          {probe?.displayPath ?? homePath}
                        </span>
                        {probe && (
                          <span className="text-[10px] shrink-0" style={{ color: 'var(--text-muted)' }}>
                            {probe.exists
                              ? `${probe.botCount} Bots · Gateway ${probe.gatewayRunning ? '在线' : '未运行'}`
                              : '目录不存在'}
                          </span>
                        )}
                      </div>
                      {configuredLocalHomes.length > 1 && (
                        <button
                          type="button"
                          disabled={savingConfig || isReadOnly}
                          onClick={() => void handleRemoveLocalHome(homePath)}
                          className="rounded p-1 cursor-pointer hover:opacity-80 disabled:opacity-40 disabled:cursor-not-allowed"
                          style={{ color: 'var(--status-error)' }}
                          title={isReadOnly ? READ_ONLY_LOCK_TOOLTIP : `移除本地路径 ${homePath}`}
                          aria-label={`移除本地路径 ${homePath}`}
                        >
                          <Trash2 size={12} />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="flex items-center gap-2 pt-1">
                <input
                  type="text"
                  disabled={savingConfig || isReadOnly}
                  value={newHomePath}
                  onChange={(e) => setNewHomePath(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleAddLocalHome();
                    }
                  }}
                  placeholder="添加自定义 $POTS_HOME 目录，例如 ~/.pots-staging"
                  className="flex-1 rounded-md px-2.5 py-1.5 font-mono-tech text-xs outline-none disabled:opacity-50 disabled:cursor-not-allowed"
                  style={{
                    backgroundColor: 'var(--bg-surface-subtle)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
                <button
                  type="button"
                  disabled={!newHomePath.trim() || savingConfig || isReadOnly}
                  onClick={() => void handleAddLocalHome()}
                  className="inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed shrink-0"
                  style={{
                    backgroundColor: 'var(--bg-surface-subtle)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                  title={isReadOnly ? READ_ONLY_LOCK_TOOLTIP : undefined}
                >
                  {savingConfig ? <Loader2 size={12} className="animate-spin" /> : <FolderPlus size={12} />}
                  添加并扫描
                </button>
              </div>
            </div>
          </section>

          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h2 className="m-0 text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                已接入主机列表（{hosts.length} 台）
              </h2>
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                仅提供扫描、连通检测、重启 Gateway 与卸载远端主机
              </span>
            </div>

            {hosts.length === 0 ? (
              <div
                className="rounded-lg p-4 text-xs text-center"
                style={{
                  backgroundColor: 'var(--bg-surface-subtle)',
                  border: '1px solid var(--border-subtle)',
                  color: 'var(--text-muted)',
                }}
              >
                当前尚无已接入主机，可添加本地 $POTS_HOME 或在下方配置 SSH 远端主机。
              </div>
            ) : (
              <div className="space-y-2">
                {hosts.map((host) => {
                  const count = bots.filter((b) => b.hostId === host.id).length;
                  const scanning = scanningHostIds.has(host.id);
                  const restarting = restartingGatewayHostIds.has(host.id);
                  const testingThis = testingExistingHostId === host.id;
                  const testNote = existingHostLatencyNote[host.id];
                  const collection = resolveHostCollectionPresentation(host);
                  const isConnectedStopped = !collection.isError && !collection.isDegraded && !host.gateway.running;

                  return (
                    <div
                      key={host.id}
                      data-host-collection-status={collection.status}
                      className="rounded-lg p-3.5 space-y-2 text-xs"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        border: collection.isError
                          ? '1px solid var(--status-error)'
                          : collection.isDegraded
                            ? '1px solid var(--status-waiting)'
                            : '1px solid var(--border-subtle)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-3 min-w-0">
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          <span
                            className="font-mono-tech font-semibold text-sm shrink-0"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            {host.alias}
                          </span>
                          <span
                            className="rounded px-1.5 py-0.5 text-[10px] font-medium shrink-0"
                            style={{
                              backgroundColor: 'var(--bg-surface-subtle)',
                              border: '1px solid var(--border-subtle)',
                              color: 'var(--text-secondary)',
                            }}
                          >
                            {host.connectionMode === 'local' ? '本机 local' : 'SSH 远端'}
                          </span>
                          {collection.isError && (
                            <span
                              className="rounded px-1.5 py-0.5 text-[10px] font-medium shrink-0"
                              style={{
                                backgroundColor: 'var(--status-error-bg)',
                                border: '1px solid var(--status-error)',
                                color: 'var(--status-error)',
                              }}
                              title={collection.tooltip}
                            >
                              采集失败
                            </span>
                          )}
                          {collection.isDegraded && (
                            <span
                              className="rounded px-1.5 py-0.5 text-[10px] font-medium shrink-0"
                              style={{
                                backgroundColor: 'var(--status-waiting-bg)',
                                border: '1px solid var(--status-waiting)',
                                color: 'var(--status-waiting)',
                              }}
                              title={collection.tooltip}
                            >
                              同步异常（缓存）
                            </span>
                          )}
                          {isConnectedStopped && (
                            <span
                              className="rounded px-1.5 py-0.5 text-[10px] font-medium shrink-0"
                              style={{
                                backgroundColor: 'var(--status-offline-bg)',
                                border: '1px solid var(--border-default)',
                                color: 'var(--text-secondary)',
                              }}
                            >
                              已连通 · Gateway 未运行
                            </span>
                          )}
                          <span
                            className="font-mono-tech text-[11px] ellipsis-line min-w-0"
                            style={{ color: 'var(--text-secondary)' }}
                            title={
                              host.connectionMode === 'local'
                                ? `${host.potsHome} (${host.gateway.serviceKind})`
                                : `${host.sshConfig?.user}@${host.sshConfig?.host}:${host.sshConfig?.port} · ${host.potsHome}`
                            }
                          >
                            {host.connectionMode === 'local'
                              ? `${host.potsHome} (${host.gateway.serviceKind})`
                              : `${host.sshConfig?.user}@${host.sshConfig?.host}:${host.sshConfig?.port} · ${host.potsHome}`}
                          </span>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {host.connectionMode === 'ssh' && (
                            <button
                              type="button"
                              disabled={testingThis || isReadOnly}
                              onClick={() => void handleTestExisting(host)}
                              className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                              style={{
                                backgroundColor: 'var(--bg-surface-subtle)',
                                border: '1px solid var(--border-default)',
                                color: 'var(--text-primary)',
                              }}
                              title={isReadOnly ? READ_ONLY_LOCK_TOOLTIP : undefined}
                            >
                              {testingThis ? <Loader2 size={11} className="animate-spin" /> : <Wifi size={11} />}
                              测试连接
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={scanning || restarting}
                            onClick={() => onScanHost(host.id)}
                            className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium cursor-pointer disabled:opacity-50"
                            style={{
                              backgroundColor: 'var(--bg-surface-subtle)',
                              border: '1px solid var(--border-default)',
                              color: 'var(--text-primary)',
                            }}
                          >
                            {scanning ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />}
                            {host.connectionMode === 'local' ? '重新扫描本机 pots' : '重新扫描'}
                          </button>
                          <button
                            type="button"
                            disabled={restarting || collection.isError || isReadOnly}
                            onClick={() => {
                              if (isReadOnly) return;
                              onRequestRestartGateway(host.id);
                            }}
                            className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                            style={{
                              backgroundColor: 'var(--bg-surface-subtle)',
                              border: '1px solid var(--border-default)',
                              color: 'var(--text-primary)',
                            }}
                            title={
                              isReadOnly
                                ? READ_ONLY_LOCK_TOOLTIP
                                : collection.isError
                                  ? `主机采集失败（${collection.summary}），请先重新扫描或测试连接`
                                  : `重启 ${host.alias} 主机 Gateway`
                            }
                          >
                            {restarting ? <Loader2 size={11} className="animate-spin" /> : <RotateCcw size={11} />}
                            重启 Gateway
                          </button>
                          {host.connectionMode === 'ssh' && (
                            <button
                              type="button"
                              disabled={isReadOnly}
                              onClick={() => {
                                if (isReadOnly) return;
                                onRequestRemoveHost(host.id);
                              }}
                              className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                              style={{
                                backgroundColor: 'var(--status-error-bg)',
                                border: '1px solid var(--status-error)',
                                color: 'var(--status-error)',
                              }}
                              title={isReadOnly ? READ_ONLY_LOCK_TOOLTIP : undefined}
                            >
                              <Trash2 size={11} />
                              移除主机
                            </button>
                          )}
                        </div>
                      </div>

                      <div
                        className="flex flex-wrap items-center gap-3 font-mono-tech text-[11px]"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {collection.isError ? (
                          <>
                            <span style={{ color: 'var(--status-error)' }}>
                              采集失败（Gateway 状态未知）
                            </span>
                            <span>上次尝试: {formatTimeHms(host.gateway.lastScanAt)}</span>
                          </>
                        ) : collection.isDegraded ? (
                          <>
                            <span style={{ color: 'var(--status-waiting)' }}>
                              同步异常（展示上次成功缓存）
                            </span>
                            <span>
                              Gateway:{' '}
                              {host.gateway.running
                                ? `运行中 (PID ${host.gateway.pid ?? '-'})`
                                : '未运行'}
                            </span>
                            <span>Pots v{host.gateway.version}</span>
                            <span>缓存 {count} 个 Bot</span>
                            <span>上次尝试: {formatTimeHms(host.gateway.lastScanAt)}</span>
                          </>
                        ) : isConnectedStopped ? (
                          <>
                            <span style={{ color: 'var(--text-secondary)' }}>
                              已连通 · Gateway 未运行
                            </span>
                            <span>OS: {host.osDescription}</span>
                            <span>发现 {count} 个 Bot</span>
                            <span>上次扫描: {formatTimeHms(host.gateway.lastScanAt)}</span>
                          </>
                        ) : (
                          <>
                            <span>OS: {host.osDescription}</span>
                            <span>Gateway PID: {host.gateway.pid ?? '-'}</span>
                            <span>Pots v{host.gateway.version}</span>
                            <span>发现 {count} 个 Bot</span>
                            <span>上次扫描: {formatTimeHms(host.gateway.lastScanAt)}</span>
                          </>
                        )}
                      </div>

                      {collection.error && (
                        <div
                          className="rounded-md px-2.5 py-2 space-y-1 text-[11px]"
                          style={{
                            backgroundColor: collection.isError
                              ? 'var(--status-error-bg)'
                              : 'var(--status-waiting-bg)',
                            border: `1px solid ${collection.isError ? 'var(--status-error)' : 'var(--status-waiting)'}`,
                            color: collection.isError
                              ? 'var(--status-error)'
                              : 'var(--status-waiting)',
                          }}
                        >
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <AlertCircle size={13} className="shrink-0" />
                              <span
                                className="font-mono-tech text-[10px] font-semibold px-1.5 py-0.5 rounded shrink-0"
                                style={{
                                  backgroundColor: 'var(--bg-surface)',
                                  border: `1px solid ${collection.isError ? 'var(--status-error)' : 'var(--status-waiting)'}`,
                                }}
                              >
                                {collection.error.code}
                              </span>
                              <span className="font-medium">{collection.error.summary}</span>
                            </div>
                            <span className="font-mono-tech text-[10px] shrink-0 opacity-85">
                              {formatTimeHms(collection.error.at)}
                            </span>
                          </div>
                          {collection.error.detail && (
                            <div
                              className="font-mono-tech text-[10px] break-all rounded px-2 py-1"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                color: 'var(--text-primary)',
                              }}
                            >
                              {collection.error.detail}
                            </div>
                          )}
                        </div>
                      )}

                      {testNote && (
                        <div
                          className="font-mono-tech text-[11px] rounded px-2 py-1"
                          style={{
                            backgroundColor: testNote.startsWith('SSH 连通')
                              ? 'var(--status-working-bg)'
                              : 'var(--status-error-bg)',
                            color: testNote.startsWith('SSH 连通')
                              ? 'var(--status-working)'
                              : 'var(--status-error)',
                          }}
                        >
                          {testNote}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section
            className="rounded-lg p-4 space-y-3.5"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-default)',
            }}
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                <Plus size={14} style={{ color: 'var(--accent-primary)' }} />
                添加 SSH 远端主机
              </div>

              <div
                className="inline-flex rounded-lg p-0.5"
                style={{
                  backgroundColor: 'var(--bg-surface-subtle)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                <button
                  type="button"
                  onClick={() => setEntryMode('ssh-config')}
                  className="rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer"
                  style={{
                    backgroundColor: entryMode === 'ssh-config' ? 'var(--bg-surface)' : 'transparent',
                    color: entryMode === 'ssh-config' ? 'var(--accent-primary)' : 'var(--text-secondary)',
                  }}
                >
                  从 ~/.ssh/config 选取
                </button>
                <button
                  type="button"
                  onClick={() => setEntryMode('manual')}
                  className="rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer"
                  style={{
                    backgroundColor: entryMode === 'manual' ? 'var(--bg-surface)' : 'transparent',
                    color: entryMode === 'manual' ? 'var(--accent-primary)' : 'var(--text-secondary)',
                  }}
                >
                  手动配置
                </button>
              </div>
            </div>

            {entryMode === 'ssh-config' && (
              <div className="space-y-2">
                <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                  本机 ~/.ssh/config 解析到的候选主机（点击卡片自动填充下方连接参数）：
                </div>
                {sshCandidates.length === 0 ? (
                  <div className="text-xs py-2" style={{ color: 'var(--text-muted)' }}>
                    候选列表中的主机已全部接入或未发现候选配置，可切换「手动配置」添加远端节点。
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {sshCandidates.map((cand) => {
                      const picked = form.alias === cand.alias && form.host === cand.host;
                      return (
                        <button
                          key={cand.alias}
                          type="button"
                          disabled={isReadOnly}
                          onClick={() => handlePickCandidate(cand)}
                          className="rounded-lg p-3 text-left text-xs cursor-pointer transition-colors space-y-1 disabled:opacity-55 disabled:cursor-not-allowed"
                          style={{
                            backgroundColor: picked ? 'var(--accent-subtle)' : 'var(--bg-surface-subtle)',
                            border: picked
                              ? '1px solid var(--accent-primary)'
                              : '1px solid var(--border-subtle)',
                          }}
                          title={isReadOnly ? READ_ONLY_LOCK_TOOLTIP : undefined}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono-tech font-semibold" style={{ color: 'var(--text-primary)' }}>
                              {cand.alias}
                            </span>
                            <span className="font-mono-tech text-[10px]" style={{ color: 'var(--accent-primary)' }}>
                              {cand.authMethod === 'ssh-agent' ? 'SSH Agent' : cand.identityFile}
                            </span>
                          </div>
                          <div className="font-mono-tech text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                            {cand.user}@{cand.host}:{cand.port} · {cand.potsHome}
                          </div>
                          <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            {cand.osDescription}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <label className="space-y-1">
                <span className="block text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  主机别名 *
                </span>
                <input
                  type="text"
                  disabled={isReadOnly}
                  value={form.alias}
                  onChange={(e) => {
                    setForm({ ...form, alias: e.target.value });
                    setTestResult(null);
                    setTestError(null);
                  }}
                  placeholder="例如 hk-prod"
                  className="w-full rounded-md px-2.5 py-1.5 font-mono-tech text-xs outline-none disabled:opacity-50 disabled:cursor-not-allowed"
                  style={{
                    backgroundColor: 'var(--bg-surface-subtle)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
              </label>

              <label className="space-y-1">
                <span className="block text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  主机地址 / IP *
                </span>
                <input
                  type="text"
                  disabled={isReadOnly}
                  value={form.host}
                  onChange={(e) => {
                    setForm({ ...form, host: e.target.value });
                    setTestResult(null);
                    setTestError(null);
                  }}
                  placeholder="198.51.100.12"
                  className="w-full rounded-md px-2.5 py-1.5 font-mono-tech text-xs outline-none disabled:opacity-50 disabled:cursor-not-allowed"
                  style={{
                    backgroundColor: 'var(--bg-surface-subtle)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
              </label>

              <label className="space-y-1">
                <span className="block text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  SSH 端口
                </span>
                <input
                  type="number"
                  disabled={isReadOnly}
                  value={form.port}
                  onChange={(e) => {
                    setForm({ ...form, port: Number(e.target.value) || 22 });
                    setTestResult(null);
                    setTestError(null);
                  }}
                  className="w-full rounded-md px-2.5 py-1.5 font-mono-tech text-xs outline-none disabled:opacity-50 disabled:cursor-not-allowed"
                  style={{
                    backgroundColor: 'var(--bg-surface-subtle)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
              </label>

              <label className="space-y-1">
                <span className="block text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  登录用户名 *
                </span>
                <input
                  type="text"
                  disabled={isReadOnly}
                  value={form.user}
                  onChange={(e) => {
                    setForm({ ...form, user: e.target.value });
                    setTestResult(null);
                    setTestError(null);
                  }}
                  placeholder="ops"
                  className="w-full rounded-md px-2.5 py-1.5 font-mono-tech text-xs outline-none disabled:opacity-50 disabled:cursor-not-allowed"
                  style={{
                    backgroundColor: 'var(--bg-surface-subtle)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
              </label>

              <label className="space-y-1">
                <span className="block text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  认证方式（不采集明文密码）
                </span>
                <select
                  disabled={isReadOnly}
                  value={form.authMethod}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (isSshAuthMethod(val)) {
                      setForm({
                        ...form,
                        authMethod: val,
                      });
                      setTestResult(null);
                      setTestError(null);
                    }
                  }}
                  className="w-full rounded-md px-2.5 py-1.5 text-xs outline-none disabled:opacity-50 disabled:cursor-not-allowed"
                  style={{
                    backgroundColor: 'var(--bg-surface-subtle)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <option value="ssh-agent">SSH Agent</option>
                  <option value="identity-file">私钥文件路径</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="block text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  远端 POTS_HOME 路径
                </span>
                <input
                  type="text"
                  disabled={isReadOnly}
                  value={form.potsHome}
                  onChange={(e) => {
                    setForm({ ...form, potsHome: e.target.value });
                    setTestResult(null);
                    setTestError(null);
                  }}
                  placeholder="~/.pots"
                  className="w-full rounded-md px-2.5 py-1.5 font-mono-tech text-xs outline-none disabled:opacity-50 disabled:cursor-not-allowed"
                  style={{
                    backgroundColor: 'var(--bg-surface-subtle)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
              </label>

              {form.authMethod === 'identity-file' && (
                <label className="space-y-1 sm:col-span-3">
                  <span className="block text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                    私钥文件路径
                  </span>
                  <input
                    type="text"
                    disabled={isReadOnly}
                    value={form.identityFile ?? ''}
                    onChange={(e) => setForm({ ...form, identityFile: e.target.value })}
                    placeholder="~/.ssh/id_ed25519"
                    className="w-full rounded-md px-2.5 py-1.5 font-mono-tech text-xs outline-none disabled:opacity-50 disabled:cursor-not-allowed"
                    style={{
                      backgroundColor: 'var(--bg-surface-subtle)',
                      border: '1px solid var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </label>
              )}
            </div>

            <div ref={testFeedbackFooterRef} className="space-y-3">
              {testError && (
                <div
                  className="rounded-lg p-3 flex items-center gap-2 font-mono-tech text-[11px]"
                  style={{
                    backgroundColor: 'var(--status-error-bg)',
                    border: '1px solid var(--status-error)',
                    color: 'var(--status-error)',
                  }}
                >
                  <AlertCircle size={13} className="shrink-0" />
                  <span>{testError}</span>
                </div>
              )}

              {testResult && (
                <div
                  className="rounded-lg p-3 space-y-1.5 font-mono-tech text-[11px]"
                  style={{
                    backgroundColor: testResult.ok
                      ? 'var(--status-working-bg)'
                      : 'var(--status-error-bg)',
                    border: testResult.ok
                      ? '1px solid var(--status-working)'
                      : '1px solid var(--status-error)',
                  }}
                >
                  {testResult.steps.map((s) => (
                    <div
                      key={s.step}
                      className="flex items-center gap-2"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      {s.status === 'ok' ? (
                        <CheckCircle2
                          size={13}
                          className="shrink-0"
                          style={{ color: 'var(--status-working)' }}
                        />
                      ) : (
                        <AlertCircle
                          size={13}
                          className="shrink-0"
                          style={{ color: 'var(--status-error)' }}
                        />
                      )}
                      <span>
                        {s.step}. {s.label}：{s.detail}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={!canTest || testing || isReadOnly}
                  onClick={() => void handleRunTest()}
                  className="inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  style={{
                    backgroundColor: 'var(--bg-surface-subtle)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                  title={isReadOnly ? READ_ONLY_LOCK_TOOLTIP : undefined}
                >
                  {testing ? <Loader2 size={13} className="animate-spin" /> : <Terminal size={13} />}
                  {testing ? '正在探测 SSH 与远端 Gateway...' : '测试连接'}
                </button>
                <button
                  type="button"
                  disabled={!testResult?.ok || adding || isReadOnly}
                  onClick={() => void handleConfirmAdd()}
                  className="inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                  style={{
                    backgroundColor: 'var(--accent-primary)',
                    color: '#FFFFFF',
                  }}
                  title={isReadOnly ? READ_ONLY_LOCK_TOOLTIP : undefined}
                >
                  {adding && <Loader2 size={13} className="animate-spin" />}
                  确认添加并同步拓扑
                </button>
              </div>
            </div>
          </section>
        </div>
      </div>
    </dialog>
  );
}
