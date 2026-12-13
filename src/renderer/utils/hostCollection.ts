import type { Host, HostCollectionError, HostCollectionStatus, ToastMessage } from '../types/pots';

export interface HostCollectionPresentation {
  readonly status: HostCollectionStatus;
  readonly isError: boolean;
  readonly isDegraded: boolean;
  readonly error?: HostCollectionError;
  readonly summary: string;
  readonly tooltip: string;
}

export interface HostScanToastContent {
  readonly tone: ToastMessage['tone'];
  readonly title: string;
  readonly description: string;
}

export function buildHostScanToast(host: Host, scannedBots: number): HostScanToastContent {
  const errorSummary = host.collectionError?.summary.trim();
  if (host.collectionStatus === 'error') {
    return {
      tone: 'error',
      title: `扫描失败 · ${host.alias}`,
      description: errorSummary || '连接或采集异常',
    };
  }
  if (host.collectionStatus === 'degraded') {
    return {
      tone: 'info',
      title: `同步异常 · ${host.alias}`,
      description: `${errorSummary || '本次采集失败'}（已保留上次成功快照，共 ${scannedBots} 个 Bot）`,
    };
  }
  return {
    tone: 'success',
    title: `${host.alias} 扫描完成`,
    description: `${host.potsHome}/bots 共同步 ${scannedBots} 个 Bot`,
  };
}

export function formatHostCollectionErrorTooltip(error: HostCollectionError): string {
  const header = `[${error.code}] ${error.summary}`;
  if (!error.detail || error.detail.trim().length === 0) {
    return header;
  }
  return `${header}\n${error.detail}`;
}

export function resolveHostCollectionPresentation(host: Host): HostCollectionPresentation {
  const status: HostCollectionStatus = host.collectionStatus ?? 'ok';
  const error = host.collectionError;
  const isError = status === 'error';
  const isDegraded = status === 'degraded' && error !== undefined;
  const summary = error?.summary ?? '连接或采集异常';
  const tooltip = error ? formatHostCollectionErrorTooltip(error) : summary;

  return {
    status,
    isError,
    isDegraded,
    error,
    summary,
    tooltip,
  };
}
