import { pathToRoot } from "../../util/path"
import { QuartzComponent, QuartzComponentConstructor, QuartzComponentProps } from "../types"
import { classNames } from "../../util/lang"
import { i18n } from "../../i18n"

const BrandTitle: QuartzComponent = ({ fileData, cfg, displayClass }: QuartzComponentProps) => {
  const title = cfg?.pageTitle ?? i18n(cfg.locale).propertyDefaults.title
  const baseDir = pathToRoot(fileData.slug!)
  return (
    <h2 class={classNames(displayClass, "page-title", "scbc-brand-title")}>
      <a href={baseDir} class="scbc-brand-link" aria-label={title}>
        <svg
          class="scbc-brand-mark"
          width="26"
          height="26"
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
          shape-rendering="crispEdges"
        >
          {/* Chiseled deepslate outer frame */}
          <rect x="1" y="0" width="14" height="1" fill="currentColor" opacity="0.45" />
          <rect x="0" y="1" width="1" height="14" fill="currentColor" opacity="0.45" />
          <rect x="1" y="15" width="14" height="1" fill="currentColor" opacity="0.25" />
          <rect x="15" y="1" width="1" height="14" fill="currentColor" opacity="0.25" />
          <rect x="1" y="1" width="14" height="14" fill="var(--scbc-slot)" />
          {/* Oxidized copper inner frame */}
          <rect x="2" y="2" width="12" height="1" fill="var(--secondary)" />
          <rect x="2" y="2" width="1" height="12" fill="var(--secondary)" />
          <rect x="2" y="13" width="12" height="1" fill="var(--secondary)" opacity="0.65" />
          <rect x="13" y="2" width="1" height="12" fill="var(--secondary)" opacity="0.65" />
          {/* Warm lantern diamond core */}
          <rect x="7" y="5" width="2" height="6" fill="var(--tertiary)" />
          <rect x="5" y="7" width="6" height="2" fill="var(--tertiary)" />
          <rect x="6" y="6" width="4" height="4" fill="var(--tertiary)" />
          <rect x="7" y="7" width="2" height="2" fill="#ffe299" />
        </svg>
        <span class="scbc-brand-text">{title}</span>
        <span class="scbc-brand-badge" aria-hidden="true">MC</span>
      </a>
    </h2>
  )
}

BrandTitle.css = `
.scbc-brand-title {
  margin: 0;
  line-height: 1.1;
}

.scbc-brand-link {
  display: inline-flex;
  align-items: center;
  gap: 0.55rem;
  color: var(--dark);
  text-decoration: none;
  font-family: var(--titleFont);
  font-size: 1.2rem;
  font-weight: 700;
  letter-spacing: -0.02em;
  white-space: nowrap;
}

.scbc-brand-link:hover {
  color: var(--secondary);
}

.scbc-brand-mark {
  flex-shrink: 0;
  width: 26px;
  height: 26px;
}

.scbc-brand-badge {
  font-family: var(--codeFont);
  font-size: 0.65rem;
  font-weight: 600;
  line-height: 1;
  letter-spacing: 0.08em;
  padding: 0.22rem 0.38rem;
  border-radius: 2px;
  color: var(--secondary);
  background: var(--highlight);
  border: 1px solid color-mix(in oklab, var(--secondary) 38%, transparent);
  transform: translateY(-1px);
}
`

export default (() => BrandTitle) satisfies QuartzComponentConstructor
