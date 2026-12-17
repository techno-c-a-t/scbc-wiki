import { QuartzComponent, QuartzComponentConstructor, QuartzComponentProps } from "../types"
// @ts-ignore
import script from "./scbcGraph.inline"
import style from "../styles/graph.scss"
import { i18n } from "../../i18n"
import { classNames } from "../../util/lang"
import type { D3Config } from "../Graph"

interface GraphOptions {
  localGraph: Partial<D3Config> | undefined
  globalGraph: Partial<D3Config> | undefined
}

const defaultOptions: GraphOptions = {
  localGraph: {
    drag: true,
    zoom: true,
    depth: 1,
    scale: 0.95,
    repelForce: 0.95,
    centerForce: 0.25,
    linkDistance: 54,
    fontSize: 0.68,
    opacityScale: 1,
    showTags: true,
    removeTags: [],
    focusOnHover: true,
    enableRadial: false,
  },
  globalGraph: {
    drag: true,
    zoom: true,
    depth: -1,
    scale: 0.9,
    repelForce: 0.6,
    centerForce: 0.25,
    linkDistance: 34,
    fontSize: 0.68,
    opacityScale: 1,
    showTags: true,
    removeTags: [],
    focusOnHover: true,
    enableRadial: true,
  },
}

export default ((opts?: Partial<GraphOptions>) => {
  const ScbcGraph: QuartzComponent = ({ displayClass, cfg }: QuartzComponentProps) => {
    const localGraph = { ...defaultOptions.localGraph, ...opts?.localGraph }
    const globalGraph = { ...defaultOptions.globalGraph, ...opts?.globalGraph }
    return (
      <div class={classNames(displayClass, "graph")}>
        <h3>{i18n(cfg.locale).components.graph.title}</h3>
        <div class="graph-outer">
          <div class="graph-container" data-cfg={JSON.stringify(localGraph)}></div>
          <button class="global-graph-icon" aria-label="Global Graph" title="Открыть глобальный граф (Ctrl+G)">
            <svg
              viewBox="0 0 16 16"
              width="16"
              height="16"
              fill="currentColor"
              aria-hidden="true"
              shape-rendering="crispEdges"
            >
              <rect x="11" y="1" width="4" height="4" />
              <rect x="1" y="11" width="4" height="4" />
              <rect x="11" y="11" width="4" height="4" />
              <rect x="1" y="1" width="4" height="4" />
              <rect x="6" y="6" width="4" height="4" />
              <rect x="5" y="5" width="1" height="1" />
              <rect x="10" y="5" width="1" height="1" />
              <rect x="5" y="10" width="1" height="1" />
              <rect x="10" y="10" width="1" height="1" />
            </svg>
          </button>
        </div>
        <div class="global-graph-outer">
          <div class="global-graph-container" data-cfg={JSON.stringify(globalGraph)}></div>
        </div>
      </div>
    )
  }

  ScbcGraph.css = style
  ScbcGraph.afterDOMLoaded = script

  return ScbcGraph
}) satisfies QuartzComponentConstructor
