import type { Host, HostCollectionError, HostCollectionStatus } from '../types/pots';

export interface HostCollectionPresentation {
  readonly status: HostCollectionStatus;
  readonly isError: boolean;
  readonly isDegraded: boolean;
  readonly error?: HostCollectionError;
  readonly summary: string;
  readonly tooltip: string;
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
