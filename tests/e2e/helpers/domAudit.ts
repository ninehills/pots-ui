import type { Page } from '@playwright/test';

export interface RectCollision {
  readonly kind: 'badge-badge' | 'badge-bot' | 'badge-host-header' | 'badge-channel';
  readonly a: string;
  readonly b: string;
  readonly overlapArea: number;
}

export interface TopologyDomAuditResult {
  readonly ok: boolean;
  readonly badgeCount: number;
  readonly badgeLabels: readonly string[];
  readonly recencyCounts: Readonly<Record<string, number>>;
  readonly pulsePathCount: number;
  readonly solidEdgeCount: number;
  readonly dormantDashedEdgeCount: number;
  readonly idleDottedEdgeCount: number;
  readonly mentionSolidArrowCount: number;
  readonly legendPresent: boolean;
  readonly legendOverlapsControls: boolean;
  readonly collisions: readonly RectCollision[];
}

export interface ViewportHeaderAuditResult {
  readonly ok: boolean;
  readonly clippedButtons: readonly string[];
  readonly sidebarOverlapsCanvas: boolean;
  readonly headerOverflow: number;
}

export async function auditTopologyDom(page: Page): Promise<TopologyDomAuditResult> {
  return page.evaluate(() => {
    interface Box {
      id: string;
      left: number;
      top: number;
      right: number;
      bottom: number;
    }

    const toBox = (id: string, rect: DOMRect): Box => ({
      id,
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
    });

    const overlapArea = (a: Box, b: Box, tolerancePx = 1): number => {
      const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (ox <= tolerancePx || oy <= tolerancePx) return 0;
      return Math.round(ox * oy);
    };

    const badgeEls = Array.from(document.querySelectorAll<HTMLElement>('[data-edge-badge]'));
    const badges: Box[] = [];
    const badgeLabels: string[] = [];
    const recencyCounts: Record<string, number> = {};

    for (const el of badgeEls) {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      const badgeId = el.getAttribute('data-edge-badge') ?? 'unknown';
      const recency = el.getAttribute('data-recency') ?? 'unknown';
      const label = (el.textContent ?? '').trim();
      badges.push(toBox(`${badgeId}(${label})`, rect));
      badgeLabels.push(label);
      recencyCounts[recency] = (recencyCounts[recency] ?? 0) + 1;
    }

    const botBoxes: Box[] = Array.from(
      document.querySelectorAll<HTMLElement>('.react-flow__node-botCard'),
    )
      .map((el) => toBox(el.getAttribute('data-id') ?? 'bot', el.getBoundingClientRect()))
      .filter((b) => b.right - b.left > 0 && b.bottom - b.top > 0);

    const hostHeaderBoxes: Box[] = Array.from(
      document.querySelectorAll<HTMLElement>('.react-flow__node-hostGroup'),
    )
      .map((el) => {
        const headerEl = el.firstElementChild?.firstElementChild as HTMLElement | null;
        const rect = headerEl ? headerEl.getBoundingClientRect() : el.getBoundingClientRect();
        const cappedBottom = headerEl ? rect.bottom : rect.top + 48;
        return {
          id: el.getAttribute('data-id') ?? 'host',
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: cappedBottom,
        };
      })
      .filter((b) => b.right - b.left > 0 && b.bottom - b.top > 0);

    const channelBoxes: Box[] = Array.from(
      document.querySelectorAll<HTMLElement>('.react-flow__node-channelGroup'),
    )
      .map((el) => toBox(el.getAttribute('data-id') ?? 'channelGroup', el.getBoundingClientRect()))
      .filter((b) => b.right - b.left > 0 && b.bottom - b.top > 0);

    const collisions: {
      kind: 'badge-badge' | 'badge-bot' | 'badge-host-header' | 'badge-channel';
      a: string;
      b: string;
      overlapArea: number;
    }[] = [];

    for (let i = 0; i < badges.length; i += 1) {
      for (let j = i + 1; j < badges.length; j += 1) {
        const area = overlapArea(badges[i], badges[j], 1);
        if (area > 0) {
          collisions.push({
            kind: 'badge-badge',
            a: badges[i].id,
            b: badges[j].id,
            overlapArea: area,
          });
        }
      }
      for (const bot of botBoxes) {
        const area = overlapArea(badges[i], bot, 1);
        if (area > 0) {
          collisions.push({
            kind: 'badge-bot',
            a: badges[i].id,
            b: bot.id,
            overlapArea: area,
          });
        }
      }
      for (const hh of hostHeaderBoxes) {
        const area = overlapArea(badges[i], hh, 1);
        if (area > 0) {
          collisions.push({
            kind: 'badge-host-header',
            a: badges[i].id,
            b: hh.id,
            overlapArea: area,
          });
        }
      }
      for (const ch of channelBoxes) {
        const area = overlapArea(badges[i], ch, 1);
        if (area > 0) {
          collisions.push({
            kind: 'badge-channel',
            a: badges[i].id,
            b: ch.id,
            overlapArea: area,
          });
        }
      }
    }

    const pulsePathCount = document.querySelectorAll('path.pots-edge-pulse').length;
    const baseEdgePaths = Array.from(
      document.querySelectorAll<SVGPathElement>('.react-flow__edge-path'),
    );

    let solidEdgeCount = 0;
    let dormantDashedEdgeCount = 0;
    let idleDottedEdgeCount = 0;
    let mentionSolidArrowCount = 0;

    for (const pathEl of baseEdgePaths) {
      const dash = (pathEl.style.strokeDasharray || '').trim();
      const markerEnd = pathEl.getAttribute('marker-end') ?? '';
      if (!dash || dash === 'none') {
        solidEdgeCount += 1;
        if (markerEnd.includes('pots-arrow-mention')) {
          mentionSolidArrowCount += 1;
        }
      } else if (dash.includes('5') && dash.includes('4')) {
        dormantDashedEdgeCount += 1;
      } else if (dash.includes('2') && dash.includes('6')) {
        idleDottedEdgeCount += 1;
      }
    }

    const legendEl = document.querySelector<HTMLElement>('[data-topology-legend="true"]');
    const controlsEl = document.querySelector<HTMLElement>('button[aria-label="放大画布"]')?.parentElement;
    let legendOverlapsControls = false;
    if (legendEl && controlsEl) {
      const lRect = legendEl.getBoundingClientRect();
      const cRect = controlsEl.getBoundingClientRect();
      if (lRect.width > 0 && cRect.width > 0) {
        legendOverlapsControls =
          overlapArea(toBox('legend', lRect), toBox('controls', cRect), 0) > 0;
      }
    }

    return {
      ok: collisions.length === 0 && Boolean(legendEl) && !legendOverlapsControls,
      badgeCount: badges.length,
      badgeLabels,
      recencyCounts,
      pulsePathCount,
      solidEdgeCount,
      dormantDashedEdgeCount,
      idleDottedEdgeCount,
      mentionSolidArrowCount,
      legendPresent: Boolean(legendEl),
      legendOverlapsControls,
      collisions,
    };
  });
}

export async function auditViewportHeader(page: Page): Promise<ViewportHeaderAuditResult> {
  return page.evaluate(() => {
    const headerEl = document.querySelector('header');
    const asideEl = document.querySelector('aside');
    const flowEl = document.querySelector('.react-flow');
    if (!headerEl || !asideEl || !flowEl) {
      return {
        ok: false,
        clippedButtons: ['missing primary landmarks'],
        sidebarOverlapsCanvas: false,
        headerOverflow: -1,
      };
    }
    const headerRect = headerEl.getBoundingClientRect();
    const clippedButtons: string[] = [];
    for (const btn of headerEl.querySelectorAll('button')) {
      const rect = btn.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.right > headerRect.right + 1 || rect.bottom > headerRect.bottom + 1 || rect.height > 40) {
        clippedButtons.push(
          `${btn.textContent?.trim() ?? ''}(${Math.round(rect.width)}x${Math.round(rect.height)})`,
        );
      }
    }
    const asideRect = asideEl.getBoundingClientRect();
    const flowRect = flowEl.getBoundingClientRect();
    const sidebarOverlapsCanvas = asideRect.right > flowRect.left + 2;
    const headerOverflow = headerEl.scrollWidth - headerEl.clientWidth;
    return {
      ok: clippedButtons.length === 0 && !sidebarOverlapsCanvas && headerOverflow <= 1,
      clippedButtons,
      sidebarOverlapsCanvas,
      headerOverflow,
    };
  });
}
