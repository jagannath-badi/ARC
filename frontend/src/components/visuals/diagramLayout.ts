import type { DiagramPayload } from '../../../shared/visualContracts';

export interface PositionedDiagramNode {
  readonly id: string;
  readonly label: string;
  readonly labelLines: readonly string[];
  readonly subtitle?: string;
  readonly subtitleLines: readonly string[];
  readonly kind: string;
  readonly layer: number;
  readonly order: number;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly cx: number;
  readonly cy: number;
}

export interface RoutedDiagramEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly label?: string;
  readonly style?: 'solid' | 'dashed';
  readonly isBackEdge: boolean;
  readonly pathD: string;
  readonly labelX: number;
  readonly labelY: number;
  readonly labelWidth: number;
}

export interface DiagramLayoutResult {
  readonly isLR: boolean;
  readonly width: number;
  readonly height: number;
  readonly nodes: readonly PositionedDiagramNode[];
  readonly edges: readonly RoutedDiagramEdge[];
}

/**
 * Wraps text into lines of at most `maxChars` without truncating any characters.
 */
export function wrapDiagramText(text: string, maxChars: number): string[] {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return [''];

  const words = normalized.split(' ');
  const lines: string[] = [];
  let current = '';

  const pushWord = (word: string) => {
    if (word.length <= maxChars) {
      if (!current) {
        current = word;
      } else if (current.length + 1 + word.length <= maxChars) {
        current += ` ${word}`;
      } else {
        lines.push(current);
        current = word;
      }
      return;
    }

    if (current) {
      lines.push(current);
      current = '';
    }
    for (let i = 0; i < word.length; i += maxChars) {
      const chunk = word.slice(i, i + maxChars);
      if (i + maxChars < word.length) {
        lines.push(chunk);
      } else {
        current = chunk;
      }
    }
  };

  for (const word of words) {
    pushWord(word);
  }
  if (current) lines.push(current);
  return lines;
}

function measureNode(
  label: string,
  subtitle: string | undefined,
  kind: string
): {
  readonly w: number;
  readonly h: number;
  readonly labelLines: readonly string[];
  readonly subtitleLines: readonly string[];
} {
  const isDecision = kind === 'decision';
  const labelLines = wrapDiagramText(label, isDecision ? 20 : 24);
  const subtitleLines = subtitle ? wrapDiagramText(subtitle, 26) : [];

  const maxLabelChars = Math.max(...labelLines.map((l) => l.length), 1);
  const maxSubChars = subtitleLines.length > 0 ? Math.max(...subtitleLines.map((l) => l.length)) : 0;
  const textW = Math.max(maxLabelChars * 6.4, maxSubChars * 5.8);
  const textH = labelLines.length * 14 + (subtitleLines.length > 0 ? 4 + subtitleLines.length * 12 : 0);

  if (isDecision) {
    return {
      w: Math.max(132, Math.min(264, Math.ceil(textW + 58))),
      h: Math.max(66, Math.ceil(textH + 34)),
      labelLines,
      subtitleLines,
    };
  }

  return {
    w: Math.max(96, Math.min(240, Math.ceil(textW + 28))),
    h: Math.max(40, Math.ceil(textH + 20)),
    labelLines,
    subtitleLines,
  };
}

function roundedOrthogonalPath(points: readonly { readonly x: number; readonly y: number }[], radius = 7): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0]!.x} ${points[0]!.y}`;
  if (points.length === 2) {
    return `M ${points[0]!.x} ${points[0]!.y} L ${points[1]!.x} ${points[1]!.y}`;
  }

  let d = `M ${points[0]!.x} ${points[0]!.y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1]!;
    const curr = points[i]!;
    const next = points[i + 1]!;

    const dx1 = curr.x - prev.x;
    const dy1 = curr.y - prev.y;
    const dx2 = next.x - curr.x;
    const dy2 = next.y - curr.y;

    const len1 = Math.hypot(dx1, dy1);
    const len2 = Math.hypot(dx2, dy2);
    if (len1 < 1 || len2 < 1) {
      d += ` L ${curr.x} ${curr.y}`;
      continue;
    }

    const r = Math.min(radius, len1 / 2, len2 / 2);
    const p1x = curr.x - (dx1 / len1) * r;
    const p1y = curr.y - (dy1 / len1) * r;
    const p2x = curr.x + (dx2 / len2) * r;
    const p2y = curr.y + (dy2 / len2) * r;

    d += ` L ${p1x.toFixed(1)} ${p1y.toFixed(1)} Q ${curr.x} ${curr.y} ${p2x.toFixed(1)} ${p2y.toFixed(1)}`;
  }

  const last = points[points.length - 1]!;
  d += ` L ${last.x} ${last.y}`;
  return d;
}

export function computeDiagramLayout(payload: DiagramPayload): DiagramLayoutResult {
  const isLR = payload.direction === 'LR';
  const nodeOrder = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  const inDegree = new Map<string, number>();

  payload.nodes.forEach((n, idx) => {
    nodeOrder.set(n.id, idx);
    outgoing.set(n.id, []);
    inDegree.set(n.id, 0);
  });

  const validEdges = payload.edges.filter((e) => nodeOrder.has(e.from) && nodeOrder.has(e.to));
  for (const edge of validEdges) {
    outgoing.get(edge.from)!.push(edge.to);
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  }

  // 1. Identify back-edges via DFS so the remaining graph is a DAG
  const visited = new Set<string>();
  const onStack = new Set<string>();
  const backEdgeIds = new Set<string>();
  const edgeLookup = new Map<string, string[]>();
  for (const edge of validEdges) {
    const key = `${edge.from}->${edge.to}`;
    const list = edgeLookup.get(key) ?? [];
    list.push(edge.id);
    edgeLookup.set(key, list);
  }

  const dfs = (u: string) => {
    visited.add(u);
    onStack.add(u);
    for (const v of outgoing.get(u) ?? []) {
      if (onStack.has(v)) {
        for (const eid of edgeLookup.get(`${u}->${v}`) ?? []) {
          backEdgeIds.add(eid);
        }
      } else if (!visited.has(v)) {
        dfs(v);
      }
    }
    onStack.delete(u);
  };

  for (const n of payload.nodes) {
    if ((inDegree.get(n.id) ?? 0) === 0 && !visited.has(n.id)) {
      dfs(n.id);
    }
  }
  for (const n of payload.nodes) {
    if (!visited.has(n.id)) {
      dfs(n.id);
    }
  }

  // 2. Assign topological longest-path layers on the DAG
  const dagOut = new Map<string, string[]>();
  const dagPreds = new Map<string, string[]>();
  const dagInDeg = new Map<string, number>();
  for (const n of payload.nodes) {
    dagOut.set(n.id, []);
    dagPreds.set(n.id, []);
    dagInDeg.set(n.id, 0);
  }
  for (const edge of validEdges) {
    if (backEdgeIds.has(edge.id)) continue;
    dagOut.get(edge.from)!.push(edge.to);
    dagPreds.get(edge.to)!.push(edge.from);
    dagInDeg.set(edge.to, (dagInDeg.get(edge.to) ?? 0) + 1);
  }

  const layerMap = new Map<string, number>();
  const queue: string[] = [];
  for (const n of payload.nodes) {
    layerMap.set(n.id, 0);
    if ((dagInDeg.get(n.id) ?? 0) === 0) queue.push(n.id);
  }

  while (queue.length > 0) {
    const u = queue.shift()!;
    const nextLayer = (layerMap.get(u) ?? 0) + 1;
    for (const v of dagOut.get(u) ?? []) {
      if (nextLayer > (layerMap.get(v) ?? 0)) {
        layerMap.set(v, nextLayer);
      }
      const rem = (dagInDeg.get(v) ?? 1) - 1;
      dagInDeg.set(v, rem);
      if (rem === 0) queue.push(v);
    }
  }

  const maxLayer = Math.max(...Array.from(layerMap.values()), 0);
  const layers: Array<typeof payload.nodes[number][]> = Array.from({ length: maxLayer + 1 }, () => []);
  for (const n of payload.nodes) {
    layers[layerMap.get(n.id) ?? 0]!.push(n);
  }

  // Order nodes within each layer using predecessor barycenter to minimize crossings
  const slotIndex = new Map<string, number>();
  layers.forEach((layerNodes, lIdx) => {
    if (lIdx > 0) {
      layerNodes.sort((a, b) => {
        const predsA = dagPreds.get(a.id) ?? [];
        const predsB = dagPreds.get(b.id) ?? [];
        const avgA =
          predsA.length > 0
            ? predsA.reduce((s, p) => s + (slotIndex.get(p) ?? 0), 0) / predsA.length
            : (nodeOrder.get(a.id) ?? 0);
        const avgB =
          predsB.length > 0
            ? predsB.reduce((s, p) => s + (slotIndex.get(p) ?? 0), 0) / predsB.length
            : (nodeOrder.get(b.id) ?? 0);
        if (avgA !== avgB) return avgA - avgB;
        return (nodeOrder.get(a.id) ?? 0) - (nodeOrder.get(b.id) ?? 0);
      });
    }
    layerNodes.forEach((n, idx) => slotIndex.set(n.id, idx));
  });

  // 3. Measure nodes & place compactly
  const measured = new Map<string, ReturnType<typeof measureNode>>();
  for (const n of payload.nodes) {
    measured.set(n.id, measureNode(n.label, n.subtitle, n.kind ?? 'stage'));
  }

  const padX = 24;
  const padY = 24;
  const gapX = isLR ? 48 : 30;
  const gapY = isLR ? 26 : 38;

  const positionedMap = new Map<string, PositionedDiagramNode>();
  const positionedList: PositionedDiagramNode[] = [];

  if (!isLR) {
    const rowWidths = layers.map(
      (ln) => ln.reduce((s, n) => s + measured.get(n.id)!.w, 0) + Math.max(0, ln.length - 1) * gapX
    );
    const maxRowWidth = Math.max(...rowWidths, 140);
    let y = padY;

    layers.forEach((ln, lIdx) => {
      const rowH = Math.max(...ln.map((n) => measured.get(n.id)!.h), 40);
      let x = padX + (maxRowWidth - rowWidths[lIdx]!) / 2;
      for (const n of ln) {
        const m = measured.get(n.id)!;
        const ny = y + (rowH - m.h) / 2;
        const pNode: PositionedDiagramNode = {
          id: n.id,
          label: n.label,
          labelLines: m.labelLines,
          subtitle: n.subtitle,
          subtitleLines: m.subtitleLines,
          kind: n.kind ?? 'stage',
          layer: lIdx,
          order: nodeOrder.get(n.id) ?? 0,
          x,
          y: ny,
          w: m.w,
          h: m.h,
          cx: x + m.w / 2,
          cy: ny + m.h / 2,
        };
        positionedMap.set(n.id, pNode);
        positionedList.push(pNode);
        x += m.w + gapX;
      }
      y += rowH + gapY;
    });
  } else {
    const colHeights = layers.map(
      (ln) => ln.reduce((s, n) => s + measured.get(n.id)!.h, 0) + Math.max(0, ln.length - 1) * gapY
    );
    const maxColHeight = Math.max(...colHeights, 60);
    let x = padX;

    layers.forEach((ln, lIdx) => {
      const colW = Math.max(...ln.map((n) => measured.get(n.id)!.w), 96);
      let y = padY + (maxColHeight - colHeights[lIdx]!) / 2;
      for (const n of ln) {
        const m = measured.get(n.id)!;
        const nx = x + (colW - m.w) / 2;
        const pNode: PositionedDiagramNode = {
          id: n.id,
          label: n.label,
          labelLines: m.labelLines,
          subtitle: n.subtitle,
          subtitleLines: m.subtitleLines,
          kind: n.kind ?? 'stage',
          layer: lIdx,
          order: nodeOrder.get(n.id) ?? 0,
          x: nx,
          y,
          w: m.w,
          h: m.h,
          cx: nx + m.w / 2,
          cy: y + m.h / 2,
        };
        positionedMap.set(n.id, pNode);
        positionedList.push(pNode);
        y += m.h + gapY;
      }
      x += colW + gapX;
    });
  }

  const contentMaxX = positionedList.length > 0 ? Math.max(...positionedList.map((n) => n.x + n.w)) : 200;
  const contentMaxY = positionedList.length > 0 ? Math.max(...positionedList.map((n) => n.y + n.h)) : 100;

  // 4. Route edges cleanly (separated branch ports, skip-layer side channels, staggered back-edges)
  const forwardOutgoingByNode = new Map<string, typeof validEdges>();
  const forwardIncomingByNode = new Map<string, typeof validEdges>();
  const parallelForwardByPair = new Map<string, typeof validEdges>();
  for (const edge of validEdges) {
    if (backEdgeIds.has(edge.id)) continue;
    const outList = forwardOutgoingByNode.get(edge.from) ?? [];
    outList.push(edge);
    forwardOutgoingByNode.set(edge.from, outList);

    const inList = forwardIncomingByNode.get(edge.to) ?? [];
    inList.push(edge);
    forwardIncomingByNode.set(edge.to, inList);

    const pairKey = `${edge.from}->${edge.to}`;
    const pairList = parallelForwardByPair.get(pairKey) ?? [];
    pairList.push(edge);
    parallelForwardByPair.set(pairKey, pairList);
  }

  // Sort outgoing & incoming lists by target/source lateral center
  for (const list of forwardOutgoingByNode.values()) {
    list.sort((a, b) => {
      const ta = positionedMap.get(a.to)!;
      const tb = positionedMap.get(b.to)!;
      return isLR ? ta.cy - tb.cy : ta.cx - tb.cx;
    });
  }
  for (const list of forwardIncomingByNode.values()) {
    list.sort((a, b) => {
      const fa = positionedMap.get(a.from)!;
      const fb = positionedMap.get(b.from)!;
      return isLR ? fa.cy - fb.cy : fa.cx - fb.cx;
    });
  }

  let backEdgeIndex = 0;
  let skipEdgeIndex = 0;
  let maxRight = contentMaxX + padX;
  let maxBottom = contentMaxY + padY;

  const routedEdges: RoutedDiagramEdge[] = validEdges.map((edge) => {
    const from = positionedMap.get(edge.from)!;
    const to = positionedMap.get(edge.to)!;
    const isBack = backEdgeIds.has(edge.id);
    const labelWidth = edge.label ? Math.max(26, edge.label.length * 6.4 + 12) : 0;

    if (isBack) {
      const idx = backEdgeIndex++;
      const isSelfLoop = edge.from === edge.to;
      if (!isLR) {
        const channelX = contentMaxX + 26 + idx * 32;
        if (isSelfLoop) {
          const sx = from.x + from.w;
          const sy = from.cy;
          const loopBottomY = from.y + from.h + 14;
          const ex = from.cx;
          const ey = from.y + from.h;
          const pathD = roundedOrthogonalPath([
            { x: sx, y: sy },
            { x: channelX, y: sy },
            { x: channelX, y: loopBottomY },
            { x: ex, y: loopBottomY },
            { x: ex, y: ey },
          ]);
          const labelX = channelX;
          const labelY = (sy + loopBottomY) / 2;
          maxRight = Math.max(maxRight, channelX + labelWidth / 2 + 16);
          maxBottom = Math.max(maxBottom, loopBottomY + 18);
          return {
            id: edge.id,
            from: edge.from,
            to: edge.to,
            label: edge.label,
            style: edge.style,
            isBackEdge: true,
            pathD,
            labelX,
            labelY,
            labelWidth,
          };
        }
        const sx = from.x + from.w;
        const sy = from.cy;
        const ex = to.x + to.w;
        const ey = to.cy;
        const pathD = roundedOrthogonalPath([
          { x: sx, y: sy },
          { x: channelX, y: sy },
          { x: channelX, y: ey },
          { x: ex, y: ey },
        ]);
        const labelX = channelX;
        const labelY = (sy + ey) / 2;
        maxRight = Math.max(maxRight, channelX + labelWidth / 2 + 16);
        return {
          id: edge.id,
          from: edge.from,
          to: edge.to,
          label: edge.label,
          style: edge.style,
          isBackEdge: true,
          pathD,
          labelX,
          labelY,
          labelWidth,
        };
      } else {
        const channelY = contentMaxY + 26 + idx * 28;
        if (isSelfLoop) {
          const sx = from.cx;
          const sy = from.y + from.h;
          const loopRightX = from.x + from.w + 14;
          const ex = from.x + from.w;
          const ey = from.cy;
          const pathD = roundedOrthogonalPath([
            { x: sx, y: sy },
            { x: sx, y: channelY },
            { x: loopRightX, y: channelY },
            { x: loopRightX, y: ey },
            { x: ex, y: ey },
          ]);
          const labelX = (sx + loopRightX) / 2;
          const labelY = channelY;
          maxRight = Math.max(maxRight, loopRightX + 18);
          maxBottom = Math.max(maxBottom, channelY + 22);
          return {
            id: edge.id,
            from: edge.from,
            to: edge.to,
            label: edge.label,
            style: edge.style,
            isBackEdge: true,
            pathD,
            labelX,
            labelY,
            labelWidth,
          };
        }
        const sx = from.cx;
        const sy = from.y + from.h;
        const ex = to.cx;
        const ey = to.y + to.h;
        const pathD = roundedOrthogonalPath([
          { x: sx, y: sy },
          { x: sx, y: channelY },
          { x: ex, y: channelY },
          { x: ex, y: ey },
        ]);
        const labelX = (sx + ex) / 2;
        const labelY = channelY;
        maxBottom = Math.max(maxBottom, channelY + 22);
        return {
          id: edge.id,
          from: edge.from,
          to: edge.to,
          label: edge.label,
          style: edge.style,
          isBackEdge: true,
          pathD,
          labelX,
          labelY,
          labelWidth,
        };
      }
    }

    const outList = forwardOutgoingByNode.get(edge.from) ?? [edge];
    const inList = forwardIncomingByNode.get(edge.to) ?? [edge];
    const pairList = parallelForwardByPair.get(`${edge.from}->${edge.to}`) ?? [edge];
    const outIdx = outList.findIndex((e) => e.id === edge.id);
    const inIdx = inList.findIndex((e) => e.id === edge.id);
    const pairIdx = pairList.findIndex((e) => e.id === edge.id);
    const inOffset = (inIdx - (inList.length - 1) / 2) * 18;
    const isSkipLayer = to.layer - from.layer > 1;
    const isParallelPair = pairList.length > 1;

    if (!isLR) {
      const tx = to.cx + inOffset;
      const ty = to.y;
      if (isParallelPair) {
        const maxPairLabelW = Math.max(
          ...pairList.map((pe) => (pe.label ? Math.max(26, pe.label.length * 6.4 + 12) : 0)),
          26
        );
        const laneStep = Math.max(42, maxPairLabelW + 14);
        const outOffset = (pairIdx - (pairList.length - 1) / 2) * 16;
        const sx = from.cx + outOffset;
        const sy = from.y + from.h;
        const laneX = (sx + tx) / 2 + (pairIdx - (pairList.length - 1) / 2) * laneStep;
        const pathD = roundedOrthogonalPath([
          { x: sx, y: sy },
          { x: sx, y: sy + 9 },
          { x: laneX, y: sy + 9 },
          { x: laneX, y: ty - 9 },
          { x: tx, y: ty - 9 },
          { x: tx, y: ty },
        ]);
        maxRight = Math.max(maxRight, laneX + labelWidth / 2 + 16);
        return {
          id: edge.id,
          from: edge.from,
          to: edge.to,
          label: edge.label,
          style: edge.style,
          isBackEdge: false,
          pathD,
          labelX: laneX,
          labelY: (sy + ty) / 2,
          labelWidth,
        };
      }
      const sideExit = outList.length > 1 && Math.abs(tx - from.cx) > 12;

      if (isSkipLayer) {
        const sIdx = skipEdgeIndex++;
        const goLeft = from.cx < contentMaxX / 2;
        const rawChannelX = goLeft
          ? Math.min(from.x, to.x) - 22 - sIdx * 20
          : Math.max(from.x + from.w, to.x + to.w) + 22 + sIdx * 20;
        const channelX = Math.max(14 + labelWidth / 2, rawChannelX);
        const sx = goLeft ? from.x : from.x + from.w;
        const sy = from.cy;
        const approachY = ty - 14;
        const pathD = roundedOrthogonalPath([
          { x: sx, y: sy },
          { x: channelX, y: sy },
          { x: channelX, y: approachY },
          { x: tx, y: approachY },
          { x: tx, y: ty },
        ]);
        const labelX = channelX;
        const labelY = (sy + approachY) / 2;
        maxRight = Math.max(maxRight, channelX + labelWidth / 2 + 16);
        return {
          id: edge.id,
          from: edge.from,
          to: edge.to,
          label: edge.label,
          style: edge.style,
          isBackEdge: false,
          pathD,
          labelX,
          labelY,
          labelWidth,
        };
      }

      if (sideExit) {
        const goLeft = tx < from.cx;
        const sx = goLeft ? from.x : from.x + from.w;
        const sy = from.cy;
        const pathD = roundedOrthogonalPath([
          { x: sx, y: sy },
          { x: tx, y: sy },
          { x: tx, y: ty },
        ]);
        const labelX = tx;
        const labelY = (sy + ty) / 2;
        return {
          id: edge.id,
          from: edge.from,
          to: edge.to,
          label: edge.label,
          style: edge.style,
          isBackEdge: false,
          pathD,
          labelX,
          labelY,
          labelWidth,
        };
      }

      const outOffset = outList.length > 1 ? (outIdx - (outList.length - 1) / 2) * 16 : 0;
      const sx = from.cx + outOffset;
      const sy = from.y + from.h;
      const midY = (sy + ty) / 2;
      const pathD =
        Math.abs(sx - tx) < 1
          ? `M ${sx} ${sy} L ${tx} ${ty}`
          : roundedOrthogonalPath([
              { x: sx, y: sy },
              { x: sx, y: midY },
              { x: tx, y: midY },
              { x: tx, y: ty },
            ]);
      return {
        id: edge.id,
        from: edge.from,
        to: edge.to,
        label: edge.label,
        style: edge.style,
        isBackEdge: false,
        pathD,
        labelX: (sx + tx) / 2,
        labelY: midY,
        labelWidth,
      };
    } else {
      const tx = to.x;
      const ty = to.cy + inOffset;
      if (isParallelPair) {
        const laneStep = 30;
        const outOffset = (pairIdx - (pairList.length - 1) / 2) * 14;
        const sx = from.x + from.w;
        const sy = from.cy + outOffset;
        const laneY = (sy + ty) / 2 + (pairIdx - (pairList.length - 1) / 2) * laneStep;
        const pathD = roundedOrthogonalPath([
          { x: sx, y: sy },
          { x: sx + 10, y: sy },
          { x: sx + 10, y: laneY },
          { x: tx - 10, y: laneY },
          { x: tx - 10, y: ty },
          { x: tx, y: ty },
        ]);
        maxBottom = Math.max(maxBottom, laneY + 18);
        return {
          id: edge.id,
          from: edge.from,
          to: edge.to,
          label: edge.label,
          style: edge.style,
          isBackEdge: false,
          pathD,
          labelX: (sx + tx) / 2,
          labelY: laneY,
          labelWidth,
        };
      }
      const sideExit = outList.length > 1 && Math.abs(ty - from.cy) > 12;

      if (isSkipLayer) {
        const sIdx = skipEdgeIndex++;
        const goTop = ty <= from.cy;
        const rawChannelY = goTop
          ? Math.min(from.y, to.y) - 22 - sIdx * 20
          : Math.max(from.y + from.h, to.y + to.h) + 22 + sIdx * 20;
        const channelY = Math.max(16, rawChannelY);
        const sx = from.cx;
        const sy = goTop ? from.y : from.y + from.h;
        const approachX = tx - 14;
        const pathD = roundedOrthogonalPath([
          { x: sx, y: sy },
          { x: sx, y: channelY },
          { x: approachX, y: channelY },
          { x: approachX, y: ty },
          { x: tx, y: ty },
        ]);
        maxBottom = Math.max(maxBottom, channelY + 20);
        return {
          id: edge.id,
          from: edge.from,
          to: edge.to,
          label: edge.label,
          style: edge.style,
          isBackEdge: false,
          pathD,
          labelX: (sx + approachX) / 2,
          labelY: channelY,
          labelWidth,
        };
      }

      if (sideExit) {
        const goTop = ty < from.cy;
        const sx = from.cx;
        const sy = goTop ? from.y : from.y + from.h;
        const pathD = roundedOrthogonalPath([
          { x: sx, y: sy },
          { x: sx, y: ty },
          { x: tx, y: ty },
        ]);
        return {
          id: edge.id,
          from: edge.from,
          to: edge.to,
          label: edge.label,
          style: edge.style,
          isBackEdge: false,
          pathD,
          labelX: sx,
          labelY: (sy + ty) / 2,
          labelWidth,
        };
      }

      const outOffset = outList.length > 1 ? (outIdx - (outList.length - 1) / 2) * 14 : 0;
      const sx = from.x + from.w;
      const sy = from.cy + outOffset;
      const midX = (sx + tx) / 2;
      const pathD =
        Math.abs(sy - ty) < 1
          ? `M ${sx} ${sy} L ${tx} ${ty}`
          : roundedOrthogonalPath([
              { x: sx, y: sy },
              { x: midX, y: sy },
              { x: midX, y: ty },
              { x: tx, y: ty },
            ]);
      return {
        id: edge.id,
        from: edge.from,
        to: edge.to,
        label: edge.label,
        style: edge.style,
        isBackEdge: false,
        pathD,
        labelX: midX,
        labelY: (sy + ty) / 2,
        labelWidth,
      };
    }
  });

  return {
    isLR,
    width: Math.ceil(maxRight),
    height: Math.ceil(maxBottom),
    nodes: positionedList,
    edges: routedEdges,
  };
}
