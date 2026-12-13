import { PageLayout, SharedLayout } from "./quartz/cfg"
import * as Component from "./quartz/components"

const explorerConfig = {
  sortFn: (a: { slugSegment: string; isFolder: boolean; displayName: string }, b: { slugSegment: string; isFolder: boolean; displayName: string }) => {
    const sectionOrder: Record<string, number> = {
      about: 1,
      members: 2,
      events: 3,
      shows: 4,
      art: 5,
    }
    if (a.isFolder !== b.isFolder) {
      return a.isFolder ? -1 : 1
    }
    const orderA = sectionOrder[a.slugSegment] ?? 99
    const orderB = sectionOrder[b.slugSegment] ?? 99
    if (orderA !== orderB) {
      return orderA - orderB
    }
    return a.displayName.localeCompare(b.displayName, "ru", {
      numeric: true,
      sensitivity: "base",
    })
  },
}

export const sharedPageComponents: SharedLayout = {
  head: Component.Head(),
  header: [],
  afterBody: [],
  footer: Component.Footer({
    links: {
      "Telegram SCBC": "https://t.me/scbcminecraft",
      "Discord SCBC": "https://discord.gg/ngPzhSCRK",
      "Подать заявку": "https://forms.gle/bVNJSPqLDX7adE4S6",
      "Контент (GitHub)": "https://github.com/techno-c-a-t/scbc-wiki-content",
    },
  }),
}

export const defaultContentPageLayout: PageLayout = {
  beforeBody: [
    Component.ConditionalRender({
      component: Component.Breadcrumbs(),
      condition: (page) => page.fileData.slug !== "index",
    }),
    Component.ArticleTitle(),
    Component.ContentMeta(),
    Component.TagList(),
  ],
  left: [
    Component.PageTitle(),
    Component.MobileOnly(Component.Spacer()),
    Component.Flex({
      components: [
        {
          Component: Component.Search(),
          grow: true,
        },
        { Component: Component.Darkmode() },
        { Component: Component.ReaderMode() },
      ],
    }),
    Component.Explorer(explorerConfig),
  ],
  right: [
    Component.Graph(),
    Component.DesktopOnly(Component.TableOfContents()),
    Component.Backlinks(),
  ],
}

export const defaultListPageLayout: PageLayout = {
  beforeBody: [Component.Breadcrumbs(), Component.ArticleTitle(), Component.ContentMeta()],
  left: [
    Component.PageTitle(),
    Component.MobileOnly(Component.Spacer()),
    Component.Flex({
      components: [
        {
          Component: Component.Search(),
          grow: true,
        },
        { Component: Component.Darkmode() },
      ],
    }),
    Component.Explorer(explorerConfig),
  ],
  right: [],
}
