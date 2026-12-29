import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createNoteLookupIndex,
  extractWikiLinks,
  normalizeTitleKey,
  resolveNoteFromIndex,
} from '../../features/links/wikiLinkParser';
import type { NoteDocument } from '../../types';

interface GraphViewProps {
  notes: NoteDocument[];
  activeNoteId: string | null;
  onSelectNote: (noteId: string) => void;
  onCreateNoteFromGhost: (title: string) => void;
}

export interface GraphNode {
  id: string;
  label: string;
  isGhost: boolean;
  degree: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
}

interface GraphEdge {
  source: string;
  target: string;
}

interface QuadCell {
  cx: number;
  cy: number;
  halfSize: number;
  mass: number;
  comX: number;
  comY: number;
  body: GraphNode | null;
  children: [QuadCell | null, QuadCell | null, QuadCell | null, QuadCell | null] | null;
}

const BARNES_HUT_THETA = 0.75;
const ALPHA_DECAY = 0.985;
const ALPHA_MIN = 0.01;
const MAX_QUAD_DEPTH = 16;

function createQuadCell(cx: number, cy: number, halfSize: number): QuadCell {
  return {
    cx,
    cy,
    halfSize,
    mass: 0,
    comX: 0,
    comY: 0,
    body: null,
    children: null,
  };
}

function quadrantIndex(cell: QuadCell, x: number, y: number): 0 | 1 | 2 | 3 {
  const east = x >= cell.cx ? 1 : 0;
  const south = y >= cell.cy ? 2 : 0;
  return (east + south) as 0 | 1 | 2 | 3;
}

function insertQuadBody(cell: QuadCell, node: GraphNode, depth: number): void {
  const prevMass = cell.mass;
  const nextMass = prevMass + 1;
  cell.comX = (cell.comX * prevMass + node.x) / nextMass;
  cell.comY = (cell.comY * prevMass + node.y) / nextMass;
  cell.mass = nextMass;

  if (prevMass === 0) {
    cell.body = node;
    return;
  }

  if (depth >= MAX_QUAD_DEPTH) {
    // Coincident nodes capped at max depth share center of mass
    cell.body = null;
    return;
  }

  if (!cell.children) {
    cell.children = [null, null, null, null];
    const existing = cell.body;
    cell.body = null;
    if (existing) {
      insertIntoChild(cell, existing, depth + 1);
    }
  }
  insertIntoChild(cell, node, depth + 1);
}

function insertIntoChild(cell: QuadCell, node: GraphNode, nextDepth: number): void {
  const idx = quadrantIndex(cell, node.x, node.y);
  const childHalf = cell.halfSize * 0.5;
  const offsetX = idx === 1 || idx === 3 ? childHalf : -childHalf;
  const offsetY = idx === 2 || idx === 3 ? childHalf : -childHalf;

  let child = cell.children![idx];
  if (!child) {
    child = createQuadCell(cell.cx + offsetX, cell.cy + offsetY, childHalf);
    cell.children![idx] = child;
  }
  insertQuadBody(child, node, nextDepth);
}

export function buildBarnesHutTree(nodes: GraphNode[]): QuadCell | null {
  if (nodes.length === 0) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    if (n.x < minX) minX = n.x;
    if (n.x > maxX) maxX = n.x;
    if (n.y < minY) minY = n.y;
    if (n.y > maxY) maxY = n.y;
  }
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const halfSize = Math.max(10, Math.max(maxX - minX, maxY - minY) * 0.5 + 1);
  const root = createQuadCell(cx, cy, halfSize);
  for (const n of nodes) {
    insertQuadBody(root, n, 0);
  }
  return root;
}

function applyBarnesHutForce(
  cell: QuadCell,
  node: GraphNode,
  alpha: number
): void {
  if (cell.mass === 0 || cell.body === node) return;

  const dx = cell.comX - node.x;
  const dy = cell.comY - node.y;
  const distSq = Math.max(120, dx * dx + dy * dy);
  const dist = Math.sqrt(distSq);
  const width = cell.halfSize * 2;

  if (!cell.children || width / dist < BARNES_HUT_THETA) {
    const force = ((950 * cell.mass) / distSq) * alpha;
    node.vx -= (dx / dist) * force;
    node.vy -= (dy / dist) * force;
    return;
  }

  for (const child of cell.children) {
    if (child) applyBarnesHutForce(child, node, alpha);
  }
}

export function GraphView({
  notes,
  activeNoteId,
  onSelectNote,
  onCreateNoteFromGhost,
}: GraphViewProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const hoveredIdRef = useRef<string | null>(null);
  hoveredIdRef.current = hoveredId;

  const activeNoteIdRef = useRef<string | null>(activeNoteId);
  activeNoteIdRef.current = activeNoteId;

  const dragRef = useRef<{
    nodeId: string | null;
    panning: boolean;
    lastX: number;
    lastY: number;
    moved: boolean;
  }>({ nodeId: null, panning: false, lastX: 0, lastY: 0, moved: false });

  const cameraRef = useRef({ x: 0, y: 0, zoom: 1 });
  const panVelocityRef = useRef({ vx: 0, vy: 0 });
  const alphaRef = useRef(1.0);
  const rafIdRef = useRef(0);
  const scheduleRenderRef = useRef<(reheatAlpha?: number) => void>(() => {});

  const { initialNodes, edges } = useMemo(() => {
    const nodeMap = new Map<string, GraphNode>();
    const edgeList: GraphEdge[] = [];
    // Issue 16 Fix: O(1) Map lookup instead of O(N) linear scan per link
    const lookupIndex = createNoteLookupIndex(notes);

    notes.forEach((n, idx) => {
      const angle = (idx / Math.max(1, notes.length)) * Math.PI * 2;
      const radius = 120 + (idx % 3) * 40;
      nodeMap.set(n.id, {
        id: n.id,
        label: n.title,
        isGhost: false,
        degree: 0,
        x: Math.cos(angle) * radius,
        y: Math.sin(angle) * radius,
        vx: 0,
        vy: 0,
      });
    });

    for (const note of notes) {
      const links = extractWikiLinks(note.content);
      const seenTargets = new Set<string>();
      for (const link of links) {
        const resolved = resolveNoteFromIndex(lookupIndex, link.targetText);
        const targetId = resolved
          ? resolved.id
          : `ghost:${normalizeTitleKey(link.targetText)}`;

        if (seenTargets.has(targetId) || targetId === note.id) continue;
        seenTargets.add(targetId);

        if (!nodeMap.has(targetId)) {
          nodeMap.set(targetId, {
            id: targetId,
            label: link.targetText,
            isGhost: true,
            degree: 0,
            x: (Math.random() - 0.5) * 240,
            y: (Math.random() - 0.5) * 240,
            vx: 0,
            vy: 0,
          });
        }

        edgeList.push({ source: note.id, target: targetId });
        const srcNode = nodeMap.get(note.id);
        const tgtNode = nodeMap.get(targetId);
        if (srcNode) srcNode.degree += 1;
        if (tgtNode) tgtNode.degree += 1;
      }
    }

    return {
      initialNodes: Array.from(nodeMap.values()),
      edges: edgeList,
    };
  }, [notes]);

  const nodesRef = useRef<GraphNode[]>([]);
  const nodeByIdRef = useRef<Map<string, GraphNode>>(new Map());
  const edgesRef = useRef<GraphEdge[]>(edges);
  edgesRef.current = edges;

  useEffect(() => {
    const cloned = initialNodes.map((n) => ({ ...n }));
    nodesRef.current = cloned;
    nodeByIdRef.current = new Map(cloned.map((n) => [n.id, n]));
    scheduleRenderRef.current(1.0);
  }, [initialNodes]);

  const requestWake = useCallback((reheatAlpha?: number) => {
    scheduleRenderRef.current(reheatAlpha);
  }, []);

  useEffect(() => {
    requestWake();
  }, [activeNoteId, hoveredId, requestWake]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const stepSimulation = () => {
      const nodes = nodesRef.current;
      const nodeById = nodeByIdRef.current;
      const alpha = alphaRef.current;
      if (alpha < ALPHA_MIN && !dragRef.current.nodeId) return;

      const tree = buildBarnesHutTree(nodes);
      for (const node of nodes) {
        node.vx += -node.x * 0.0025 * alpha;
        node.vy += -node.y * 0.0025 * alpha;
        if (tree) {
          applyBarnesHutForce(tree, node, alpha);
        }
      }

      // Spring attraction along edges
      for (const edge of edgesRef.current) {
        const s = nodeById.get(edge.source);
        const t = nodeById.get(edge.target);
        if (!s || !t) continue;
        const dx = t.x - s.x;
        const dy = t.y - s.y;
        const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy));
        const targetDist = 115;
        const pull = (dist - targetDist) * 0.015 * alpha;
        const fx = (dx / dist) * pull;
        const fy = (dy / dist) * pull;
        s.vx += fx;
        s.vy += fy;
        t.vx -= fx;
        t.vy -= fy;
      }

      for (const n of nodes) {
        if (dragRef.current.nodeId === n.id) {
          n.vx = 0;
          n.vy = 0;
          continue;
        }
        n.vx *= 0.84;
        n.vy *= 0.84;
        n.x += n.vx;
        n.y += n.vy;
      }

      if (dragRef.current.nodeId) {
        alphaRef.current = Math.max(alphaRef.current, 0.35);
      } else {
        alphaRef.current *= ALPHA_DECAY;
      }
    };

    const drawFrame = () => {
      rafIdRef.current = 0;
      stepSimulation();

      // Apply smooth inertial camera panning after mouse release
      if (!dragRef.current.panning) {
        const pv = panVelocityRef.current;
        if (Math.abs(pv.vx) > 0.08 || Math.abs(pv.vy) > 0.08) {
          cameraRef.current.x += pv.vx;
          cameraRef.current.y += pv.vy;
          pv.vx *= 0.88;
          pv.vy *= 0.88;
        } else {
          pv.vx = 0;
          pv.vy = 0;
        }
      }

      const dpr = window.devicePixelRatio || 1;
      const w = canvas.width / dpr;
      const h = canvas.height / dpr;
      const cam = cameraRef.current;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);

      ctx.translate(w / 2 + cam.x, h / 2 + cam.y);
      ctx.scale(cam.zoom, cam.zoom);

      const nodes = nodesRef.current;
      const nodeById = nodeByIdRef.current;
      const focusId = hoveredIdRef.current ?? activeNoteIdRef.current;

      const connectedToFocus = new Set<string>();
      if (focusId) {
        connectedToFocus.add(focusId);
        for (const e of edgesRef.current) {
          if (e.source === focusId) connectedToFocus.add(e.target);
          if (e.target === focusId) connectedToFocus.add(e.source);
        }
      }

      const styles = getComputedStyle(document.documentElement);
      const accentColor = styles.getPropertyValue('--accent').trim() || '#2383e2';
      const edgeColor = styles.getPropertyValue('--graph-edge').trim() || 'rgba(115,114,110,0.28)';
      const edgeActiveColor =
        styles.getPropertyValue('--graph-edge-active').trim() || 'rgba(35,131,226,0.72)';
      const nodeColor = styles.getPropertyValue('--graph-node').trim() || '#6b6a66';
      const ghostColor = styles.getPropertyValue('--graph-node-ghost').trim() || '#b8b7b2';
      const labelColor = styles.getPropertyValue('--graph-label').trim() || '#3f3e3b';
      const labelGhostColor = styles.getPropertyValue('--graph-label-ghost').trim() || '#8f8e8a';

      // Draw edges
      for (const edge of edgesRef.current) {
        const s = nodeById.get(edge.source);
        const t = nodeById.get(edge.target);
        if (!s || !t) continue;
        const highlighted =
          focusId && (edge.source === focusId || edge.target === focusId);
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(t.x, t.y);
        ctx.strokeStyle = highlighted ? edgeActiveColor : edgeColor;
        ctx.lineWidth = highlighted ? 1.8 : 1;
        ctx.stroke();
      }

      // Draw nodes
      for (const node of nodes) {
        const radius = Math.min(14, 6 + node.degree * 1.4);
        const isActive = node.id === activeNoteIdRef.current;
        const isHovered = node.id === hoveredIdRef.current;
        // Single-focus rule: highlight ONLY the currently focused node (hover overrides active)
        const isPrimaryFocus = node.id === focusId;
        const isSecondaryActive = isActive && hoveredIdRef.current !== null && !isHovered;
        const dimmed = focusId ? !connectedToFocus.has(node.id) : false;

        ctx.save();
        if (dimmed) ctx.globalAlpha = 0.26;

        ctx.beginPath();
        ctx.arc(node.x, node.y, radius, 0, Math.PI * 2);
        if (node.isGhost) {
          ctx.fillStyle = isPrimaryFocus ? accentColor : ghostColor;
          ctx.fill();
          ctx.setLineDash([3, 3]);
          ctx.strokeStyle = isPrimaryFocus ? accentColor : nodeColor;
          ctx.stroke();
          ctx.setLineDash([]);
        } else {
          ctx.fillStyle = isPrimaryFocus ? accentColor : nodeColor;
          ctx.fill();
          if (isSecondaryActive) {
            ctx.beginPath();
            ctx.arc(node.x, node.y, radius + 3.5, 0, Math.PI * 2);
            ctx.strokeStyle = accentColor;
            ctx.lineWidth = 1.6;
            ctx.stroke();
          }
        }

        ctx.font = `${isPrimaryFocus ? '600 ' : ''}12px Pretendard, -apple-system, sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillStyle = isPrimaryFocus
          ? accentColor
          : node.isGhost
          ? labelGhostColor
          : labelColor;
        ctx.fillText(node.label, node.x, node.y + radius + 15);
        ctx.restore();
      }

      ctx.restore();

      const hasInertia =
        Math.abs(panVelocityRef.current.vx) > 0.08 ||
        Math.abs(panVelocityRef.current.vy) > 0.08;

      // Issue 16 Fix: Stop requestAnimationFrame once alpha & pan inertia settle
      if (alphaRef.current >= ALPHA_MIN || dragRef.current.nodeId !== null || hasInertia) {
        rafIdRef.current = requestAnimationFrame(drawFrame);
      }
    };

    const scheduleRender = (reheatAlpha?: number) => {
      if (reheatAlpha !== undefined) {
        alphaRef.current = Math.max(alphaRef.current, reheatAlpha);
      }
      if (rafIdRef.current === 0) {
        rafIdRef.current = requestAnimationFrame(drawFrame);
      }
    };
    scheduleRenderRef.current = scheduleRender;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      // Apply smooth inertial camera panning after mouse release
      if (!dragRef.current.panning) {
        const pv = panVelocityRef.current;
        if (Math.abs(pv.vx) > 0.08 || Math.abs(pv.vy) > 0.08) {
          cameraRef.current.x += pv.vx;
          cameraRef.current.y += pv.vy;
          pv.vx *= 0.88;
          pv.vy *= 0.88;
        } else {
          pv.vx = 0;
          pv.vy = 0;
        }
      }

      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
      scheduleRender();
    };
    resize();
    window.addEventListener('resize', resize);
    scheduleRender(1.0);

    const themeObserver = new MutationObserver(() => {
      scheduleRender();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });

    return () => {
      themeObserver.disconnect();
      if (rafIdRef.current !== 0) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = 0;
      }
      window.removeEventListener('resize', resize);
    };
  }, []);

  const toWorld = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const cam = cameraRef.current;
    return {
      x: (clientX - rect.left - rect.width / 2 - cam.x) / cam.zoom,
      y: (clientY - rect.top - rect.height / 2 - cam.y) / cam.zoom,
    };
  };

  const findNodeAt = (wx: number, wy: number): GraphNode | null => {
    for (let i = nodesRef.current.length - 1; i >= 0; i -= 1) {
      const n = nodesRef.current[i];
      const r = Math.min(14, 6 + n.degree * 1.4) + 6;
      const dx = wx - n.x;
      const dy = wy - n.y;
      if (dx * dx + dy * dy <= r * r) return n;
    }
    return null;
  };

  return (
    <div className="relative flex-1 overflow-hidden bg-[var(--bg-canvas)]">
      <div className="pointer-events-none absolute left-6 top-5 z-10 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-xs">
        <div className="font-semibold text-[var(--text-primary)]">
          지식 그래프 · {initialNodes.length}개 노드 · {edges.length}개 연결
        </div>
        <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
          노드 클릭: 노트 열기 · 드래그: 이동 · 휠: 확대/축소
        </div>
      </div>

      <canvas
        ref={canvasRef}
        className="h-full w-full cursor-grab active:cursor-grabbing"
        onMouseDown={(e) => {
          const w = toWorld(e.clientX, e.clientY);
          const hit = findNodeAt(w.x, w.y);
          dragRef.current = {
            nodeId: hit?.id ?? null,
            panning: !hit,
            lastX: e.clientX,
            lastY: e.clientY,
            moved: false,
          };
          if (hit) requestWake(0.4);
        }}
        onMouseMove={(e) => {
          const d = dragRef.current;
          const dx = e.clientX - d.lastX;
          const dy = e.clientY - d.lastY;
          if (Math.abs(dx) > 2 || Math.abs(dy) > 2) d.moved = true;
          d.lastX = e.clientX;
          d.lastY = e.clientY;

          if (d.nodeId) {
            const w = toWorld(e.clientX, e.clientY);
            const node = nodeByIdRef.current.get(d.nodeId);
            if (node) {
              node.x = w.x;
              node.y = w.y;
            }
            requestWake(0.35);
            return;
          }
          if (d.panning) {
            cameraRef.current.x += dx;
            cameraRef.current.y += dy;
            panVelocityRef.current = { vx: dx * 0.72, vy: dy * 0.72 };
            // Subtle elastic parallax so nodes feel fluid rather than rigid
            for (const n of nodesRef.current) {
              n.vx -= dx * 0.012;
              n.vy -= dy * 0.012;
            }
            requestWake(0.18);
            return;
          }

          const w = toWorld(e.clientX, e.clientY);
          const hit = findNodeAt(w.x, w.y);
          const nextHover = hit?.id ?? null;
          if (nextHover !== hoveredIdRef.current) {
            setHoveredId(nextHover);
          }
        }}
        onMouseUp={() => {
          const d = dragRef.current;
          if (d.nodeId && !d.moved) {
            const node = nodeByIdRef.current.get(d.nodeId);
            if (node) {
              if (node.isGhost) onCreateNoteFromGhost(node.label);
              else onSelectNote(node.id);
            }
          }
          dragRef.current.nodeId = null;
          dragRef.current.panning = false;
          requestWake();
        }}
        onMouseLeave={() => {
          dragRef.current.nodeId = null;
          dragRef.current.panning = false;
          setHoveredId(null);
          requestWake();
        }}
        onWheel={(e) => {
          e.preventDefault();
          const canvas = canvasRef.current;
          if (!canvas) return;
          const rect = canvas.getBoundingClientRect();
          const cam = cameraRef.current;
          const factor = e.deltaY < 0 ? 1.09 : 0.92;
          const nextZoom = Math.min(2.6, Math.max(0.35, cam.zoom * factor));
          // Cursor-centered zoom
          const mx = e.clientX - rect.left - rect.width / 2;
          const my = e.clientY - rect.top - rect.height / 2;
          const ratio = nextZoom / cam.zoom;
          cam.x = mx - (mx - cam.x) * ratio;
          cam.y = my - (my - cam.y) * ratio;
          cam.zoom = nextZoom;
          requestWake();
        }}
      />

      {/* Minimal Zoom / Recenter Controls */}
      <div className="absolute bottom-5 right-6 z-10 flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1 text-xs">
        <button
          type="button"
          onClick={() => {
            cameraRef.current.zoom = Math.min(2.6, cameraRef.current.zoom * 1.2);
            requestWake();
          }}
          className="rounded px-2 py-1 text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
          title="확대"
        >
          +
        </button>
        <button
          type="button"
          onClick={() => {
            cameraRef.current.zoom = Math.max(0.35, cameraRef.current.zoom * 0.82);
            requestWake();
          }}
          className="rounded px-2 py-1 text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
          title="축소"
        >
          −
        </button>
        <div className="h-3.5 w-px bg-[var(--border-hairline)]" />
        <button
          type="button"
          onClick={() => {
            cameraRef.current = { x: 0, y: 0, zoom: 1 };
            panVelocityRef.current = { vx: 0, vy: 0 };
            requestWake(0.5);
          }}
          className="rounded px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
          title="중앙으로 맞춤"
        >
          맞춤
        </button>
      </div>
    </div>
  );
}
