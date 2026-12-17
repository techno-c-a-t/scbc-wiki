import type { ContentDetails } from "../../plugins/emitters/contentIndex"
import {
  SimulationNodeDatum,
  SimulationLinkDatum,
  forceSimulation,
  forceManyBody,
  forceCenter,
  forceLink,
  forceCollide,
  forceRadial,
  zoomIdentity,
  select,
  drag,
  zoom,
} from "d3"
import { registerEscapeHandler, removeAllChildren } from "../scripts/util"
import { FullSlug, SimpleSlug, getFullSlug, resolveRelative, simplifySlug } from "../../util/path"
import type { D3Config } from "../Graph"

type NodeData = {
  id: SimpleSlug
  text: string
  tags: string[]
  radius: number
  isTag: boolean
  isCurrent: boolean
} & SimulationNodeDatum

type SimpleLinkData = {
  source: SimpleSlug
  target: SimpleSlug
}

type LinkData = {
  source: NodeData
  target: NodeData
} & SimulationLinkDatum<NodeData>

const localStorageKey = "graph-visited"
function getVisited(): Set<SimpleSlug> {
  try {
    return new Set(JSON.parse(localStorage.getItem(localStorageKey) ?? "[]"))
  } catch {
    return new Set()
  }
}

function addToVisited(slug: SimpleSlug) {
  try {
    const visited = getVisited()
    visited.add(slug)
    localStorage.setItem(localStorageKey, JSON.stringify([...visited]))
  } catch {
    // ignore storage errors
  }
}

async function renderGraph(graph: HTMLElement, fullSlug: FullSlug) {
  const slug = simplifySlug(fullSlug)
  const visited = getVisited()
  removeAllChildren(graph)

  const cfg = JSON.parse(graph.dataset["cfg"]!) as D3Config
  let depth = cfg.depth
  const {
    drag: enableDrag,
    zoom: enableZoom,
    scale,
    repelForce,
    centerForce,
    linkDistance,
    fontSize,
    removeTags,
    showTags,
    focusOnHover,
    enableRadial,
  } = cfg

  const rawData = await fetchData
  const data = new Map<SimpleSlug, ContentDetails>(
    Object.entries<ContentDetails>(rawData).map(([k, v]) => [simplifySlug(k as FullSlug), v]),
  )

  const links: SimpleLinkData[] = []
  const tags: SimpleSlug[] = []
  const validLinks = new Set(data.keys())

  for (const [source, details] of data.entries()) {
    const outgoing = details.links ?? []
    for (const dest of outgoing) {
      const target = simplifySlug(dest as unknown as FullSlug)
      if (validLinks.has(target)) {
        links.push({ source, target })
      }
    }

    if (showTags) {
      const localTags = (details.tags ?? [])
        .filter((tag) => !removeTags.includes(tag))
        .map((tag) => simplifySlug(("tags/" + tag) as FullSlug))

      for (const tag of localTags) {
        if (!tags.includes(tag)) tags.push(tag)
        links.push({ source, target: tag })
      }
    }
  }

  const neighbourhood = new Set<SimpleSlug>()
  const wl: (SimpleSlug | "__SENTINEL")[] = [slug, "__SENTINEL"]
  if (depth >= 0) {
    while (depth >= 0 && wl.length > 0) {
      const cur = wl.shift()!
      if (cur === "__SENTINEL") {
        depth--
        wl.push("__SENTINEL")
      } else {
        neighbourhood.add(cur)
        for (const l of links) {
          if (l.source === cur && !neighbourhood.has(l.target)) wl.push(l.target)
          if (l.target === cur && !neighbourhood.has(l.source)) wl.push(l.source)
        }
      }
    }
  } else {
    validLinks.forEach((id) => neighbourhood.add(id))
    if (showTags) tags.forEach((tag) => neighbourhood.add(tag))
  }

  const filteredLinks = links.filter((l) => neighbourhood.has(l.source) && neighbourhood.has(l.target))
  const degree = new Map<SimpleSlug, number>()
  for (const l of filteredLinks) {
    degree.set(l.source, (degree.get(l.source) ?? 0) + 1)
    degree.set(l.target, (degree.get(l.target) ?? 0) + 1)
  }

  const nodes: NodeData[] = [...neighbourhood].map((url) => {
    const isTag = url.startsWith("tags/")
    const text = isTag ? "#" + url.substring(5) : (data.get(url)?.title ?? url)
    const numLinks = degree.get(url) ?? 0
    return {
      id: url,
      text,
      tags: data.get(url)?.tags ?? [],
      radius: Math.min(8.5, 3.5 + Math.sqrt(numLinks) * 1.15),
      isTag,
      isCurrent: url === slug,
    }
  })

  const nodeById = new Map(nodes.map((n) => [n.id, n]))
  const graphLinks: LinkData[] = filteredLinks
    .map((l) => ({
      source: nodeById.get(l.source)!,
      target: nodeById.get(l.target)!,
    }))
    .filter((l) => l.source && l.target)

  const width = Math.max(graph.offsetWidth || graph.clientWidth, 240)
  const height = Math.max(graph.offsetHeight || graph.clientHeight, 250)
  const dpr = Math.min(window.devicePixelRatio || 1, 2)

  const canvas = document.createElement("canvas")
  canvas.width = Math.round(width * dpr)
  canvas.height = Math.round(height * dpr)
  canvas.style.width = `${width}px`
  canvas.style.height = `${height}px`
  canvas.style.display = "block"
  graph.appendChild(canvas)

  const ctx = canvas.getContext("2d")
  if (!ctx) return () => {}

  const styles = getComputedStyle(document.documentElement)
  const colorSecondary = styles.getPropertyValue("--secondary").trim() || "#4ac292"
  const colorTertiary = styles.getPropertyValue("--tertiary").trim() || "#e6a84e"
  const colorGray = styles.getPropertyValue("--gray").trim() || "#8e95a0"
  const colorLightgray = styles.getPropertyValue("--lightgray").trim() || "#272b30"
  const colorDark = styles.getPropertyValue("--dark").trim() || "#f4f1ea"
  const colorSlot = styles.getPropertyValue("--scbc-slot").trim() || "#101214"
  const bodyFont = styles.getPropertyValue("--bodyFont").trim() || "sans-serif"

  const simulation = forceSimulation<NodeData>(nodes)
    .force("charge", forceManyBody().strength(-110 * repelForce))
    .force("center", forceCenter(0, 0).strength(centerForce))
    .force("link", forceLink<NodeData, LinkData>(graphLinks).distance(linkDistance))
    .force("collide", forceCollide<NodeData>((n) => n.radius + 8).iterations(3))

  const radialR = (Math.min(width, height) / 2) * 0.78
  if (enableRadial) {
    simulation.force("radial", forceRadial<NodeData>(radialR, 0, 0).strength(0.2))
  }

  // Pre-tick briefly so the graph opens already settled and visible immediately
  for (let i = 0; i < 60; i++) simulation.tick()

  let currentTransform = zoomIdentity.translate(width / 2, height / 2).scale(scale)
  let hoveredNode: NodeData | null = null
  const neighbours = new Set<SimpleSlug>()
  let dragStartTime = 0
  let isDragging = false

  function updateHover(node: NodeData | null) {
    hoveredNode = node
    neighbours.clear()
    if (node) {
      neighbours.add(node.id)
      for (const l of graphLinks) {
        if (l.source.id === node.id) neighbours.add(l.target.id)
        if (l.target.id === node.id) neighbours.add(l.source.id)
      }
    }
    canvas.style.cursor = node ? "pointer" : "grab"
  }

  function screenToSim(sx: number, sy: number): [number, number] {
    return [(sx - currentTransform.x) / currentTransform.k, (sy - currentTransform.y) / currentTransform.k]
  }

  function findNodeAt(sx: number, sy: number): NodeData | null {
    const [x, y] = screenToSim(sx, sy)
    const hitPad = 6 / currentTransform.k
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i]
      const dx = x - (n.x ?? 0)
      const dy = y - (n.y ?? 0)
      const r = n.radius + hitPad
      if (dx * dx + dy * dy <= r * r) return n
    }
    return null
  }

  function draw() {
    ctx!.save()
    ctx!.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx!.clearRect(0, 0, width, height)

    ctx!.translate(currentTransform.x, currentTransform.y)
    ctx!.scale(currentTransform.k, currentTransform.k)

    const isLocal = cfg.depth >= 0
    const showAllLabels = isLocal && nodes.length <= 8

    // Draw edges
    for (const l of graphLinks) {
      const sx = l.source.x ?? 0
      const sy = l.source.y ?? 0
      const tx = l.target.x ?? 0
      const ty = l.target.y ?? 0
      const active =
        hoveredNode !== null && (l.source.id === hoveredNode.id || l.target.id === hoveredNode.id)
      ctx!.beginPath()
      ctx!.moveTo(sx, sy)
      ctx!.lineTo(tx, ty)
      ctx!.lineWidth = (active ? 1.5 : 1) / currentTransform.k
      ctx!.strokeStyle = active ? colorGray : colorLightgray
      ctx!.globalAlpha = hoveredNode && focusOnHover ? (active ? 0.95 : 0.16) : 0.7
      ctx!.stroke()
    }

    // Draw voxel-crisp nodes
    for (const n of nodes) {
      const x = n.x ?? 0
      const y = n.y ?? 0
      const active = hoveredNode === null || !focusOnHover || neighbours.has(n.id)
      ctx!.globalAlpha = active ? 1 : 0.22

      const r = n.radius
      if (n.isCurrent) {
        // Current node: Oxidized Copper diamond with subtle outline
        ctx!.save()
        ctx!.translate(x, y)
        ctx!.rotate(Math.PI / 4)
        ctx!.fillStyle = colorSecondary
        ctx!.fillRect(-r, -r, r * 2, r * 2)
        ctx!.strokeStyle = colorDark
        ctx!.lineWidth = 1.2 / currentTransform.k
        ctx!.strokeRect(-r, -r, r * 2, r * 2)
        ctx!.restore()
      } else if (n.isTag) {
        // Tag node: Hollow Lantern Amber square
        ctx!.fillStyle = colorSlot
        ctx!.fillRect(x - r, y - r, r * 2, r * 2)
        ctx!.strokeStyle = colorTertiary
        ctx!.lineWidth = 1.6 / currentTransform.k
        ctx!.strokeRect(x - r, y - r, r * 2, r * 2)
      } else {
        // Regular page node: crisp square block
        ctx!.fillStyle = visited.has(n.id) ? colorTertiary : colorGray
        ctx!.fillRect(x - r * 0.85, y - r * 0.85, r * 1.7, r * 1.7)
      }
    }

    // Draw labels
    const labelPx = Math.max(9.5, fontSize * 15) / currentTransform.k
    ctx!.font = `500 ${labelPx}px ${bodyFont}`
    ctx!.textAlign = "center"
    ctx!.textBaseline = "bottom"
    for (const n of nodes) {
      const isHovered = hoveredNode?.id === n.id
      const isNeighbour = hoveredNode !== null && neighbours.has(n.id)
      const labelVisible =
        isHovered ||
        isNeighbour ||
        n.isCurrent ||
        showAllLabels ||
        currentTransform.k >= 1.35

      if (!labelVisible) continue
      const x = n.x ?? 0
      const y = (n.y ?? 0) - n.radius - 4 / currentTransform.k
      ctx!.globalAlpha = isHovered || n.isCurrent ? 1 : isNeighbour ? 0.92 : 0.72
      ctx!.fillStyle = isHovered || n.isCurrent ? colorDark : colorGray
      ctx!.fillText(n.text, x, y)
    }

    ctx!.restore()
  }

  let rafId = 0
  let drawQueued = false
  let stopped = false

  function scheduleDraw() {
    if (stopped || drawQueued) return
    drawQueued = true
    rafId = requestAnimationFrame(() => {
      drawQueued = false
      if (stopped) return
      draw()
    })
  }

  simulation.on("tick", scheduleDraw)
  scheduleDraw()

  const onMouseMove = (e: MouseEvent) => {
    if (isDragging) return
    const rect = canvas.getBoundingClientRect()
    const next = findNodeAt(e.clientX - rect.left, e.clientY - rect.top)
    if (next?.id !== hoveredNode?.id) {
      updateHover(next)
      scheduleDraw()
    }
  }
  const onMouseLeave = () => {
    if (!isDragging && hoveredNode !== null) {
      updateHover(null)
      scheduleDraw()
    }
  }
  canvas.addEventListener("mousemove", onMouseMove)
  canvas.addEventListener("mouseleave", onMouseLeave)

  const sel = select<HTMLCanvasElement, unknown>(canvas)

  if (enableDrag) {
    sel.call(
      drag<HTMLCanvasElement, unknown>()
        .subject((event) => {
          const rect = canvas.getBoundingClientRect()
          const sx = event.sourceEvent.clientX - rect.left
          const sy = event.sourceEvent.clientY - rect.top
          return findNodeAt(sx, sy) ?? undefined
        })
        .on("start", (event) => {
          if (!event.subject) return
          if (!event.active) simulation.alphaTarget(0.3).restart()
          event.subject.fx = event.subject.x
          event.subject.fy = event.subject.y
          dragStartTime = Date.now()
          isDragging = true
        })
        .on("drag", (event) => {
          if (!event.subject) return
          const rect = canvas.getBoundingClientRect()
          const [sx, sy] = screenToSim(
            event.sourceEvent.clientX - rect.left,
            event.sourceEvent.clientY - rect.top,
          )
          event.subject.fx = sx
          event.subject.fy = sy
        })
        .on("end", (event) => {
          if (!event.subject) return
          if (!event.active) simulation.alphaTarget(0)
          event.subject.fx = null
          event.subject.fy = null
          isDragging = false
          if (Date.now() - dragStartTime < 350) {
            const target = resolveRelative(fullSlug, event.subject.id)
            window.spaNavigate(new URL(target, window.location.toString()))
          }
        }),
    )
  }

  if (enableZoom) {
    const zoomBehavior = zoom<HTMLCanvasElement, unknown>()
      .scaleExtent([0.25, 4])
      .on("zoom", (event) => {
        currentTransform = event.transform
        scheduleDraw()
      })
    sel.call(zoomBehavior).call(zoomBehavior.transform, currentTransform)
  }

  return () => {
    stopped = true
    cancelAnimationFrame(rafId)
    simulation.on("tick", null)
    simulation.stop()
    canvas.removeEventListener("mousemove", onMouseMove)
    canvas.removeEventListener("mouseleave", onMouseLeave)
  }
}

let localGraphCleanups: (() => void)[] = []
let globalGraphCleanups: (() => void)[] = []

function cleanupLocalGraphs() {
  for (const cleanup of localGraphCleanups) cleanup()
  localGraphCleanups = []
}

function cleanupGlobalGraphs() {
  for (const cleanup of globalGraphCleanups) cleanup()
  globalGraphCleanups = []
}

document.addEventListener("nav", async (e: CustomEventMap["nav"]) => {
  const slug = e.detail.url
  addToVisited(simplifySlug(slug))

  async function renderLocalGraph() {
    cleanupLocalGraphs()
    const containers = document.getElementsByClassName("graph-container")
    for (const container of containers) {
      localGraphCleanups.push(await renderGraph(container as HTMLElement, slug))
    }
  }

  await renderLocalGraph()
  const handleThemeChange = () => {
    void renderLocalGraph()
  }
  document.addEventListener("themechange", handleThemeChange)
  window.addCleanup(() => {
    document.removeEventListener("themechange", handleThemeChange)
  })

  const globalOuters = [...document.getElementsByClassName("global-graph-outer")] as HTMLElement[]
  async function renderGlobalGraph() {
    const curSlug = getFullSlug(window)
    for (const outer of globalOuters) {
      outer.classList.add("active")
      const sidebar = outer.closest(".sidebar") as HTMLElement
      if (sidebar) sidebar.style.zIndex = "1"
      const container = outer.querySelector(".global-graph-container") as HTMLElement
      registerEscapeHandler(outer, hideGlobalGraph)
      if (container) {
        globalGraphCleanups.push(await renderGraph(container, curSlug))
      }
    }
  }

  function hideGlobalGraph() {
    cleanupGlobalGraphs()
    for (const outer of globalOuters) {
      outer.classList.remove("active")
      const sidebar = outer.closest(".sidebar") as HTMLElement
      if (sidebar) sidebar.style.zIndex = ""
    }
  }

  function shortcutHandler(e: HTMLElementEventMap["keydown"]) {
    if (e.key === "g" && (e.ctrlKey || e.metaKey) && !e.shiftKey) {
      e.preventDefault()
      const anyOpen = globalOuters.some((c) => c.classList.contains("active"))
      anyOpen ? hideGlobalGraph() : void renderGlobalGraph()
    }
  }

  const icons = document.getElementsByClassName("global-graph-icon")
  Array.from(icons).forEach((icon) => {
    icon.addEventListener("click", renderGlobalGraph)
    window.addCleanup(() => icon.removeEventListener("click", renderGlobalGraph))
  })

  document.addEventListener("keydown", shortcutHandler)
  window.addCleanup(() => {
    document.removeEventListener("keydown", shortcutHandler)
    cleanupLocalGraphs()
    cleanupGlobalGraphs()
  })
})
