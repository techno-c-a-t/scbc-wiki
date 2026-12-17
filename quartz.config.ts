import { QuartzConfig } from "./quartz/cfg"
import * as Plugin from "./quartz/plugins"
import { ScbcHead } from "./quartz/plugins/scbc/ScbcHead"

/**
 * Quartz 4 Configuration for SCBC Wiki
 * Theme: Polished Deepslate & Lantern Glow (Dark) / Cartographer's Parchment (Light)
 */
const config: QuartzConfig = {
  configuration: {
    pageTitle: "SCBC Wiki",
    pageTitleSuffix: " | SCBC Wiki",
    enableSPA: true,
    enablePopovers: true,
    analytics: null,
    locale: "ru-RU",
    baseUrl: "wiki.technocat.cc",
    ignorePatterns: ["private", "templates", ".obsidian", "_raw_export", "README.md", "LICENSE"],
    defaultDateType: "modified",
    theme: {
      fontOrigin: "googleFonts",
      cdnCaching: true,
      typography: {
        title: { name: "Pixelify Sans", weights: [600, 700] },
        header: { name: "Onest", weights: [500, 600, 700] },
        body: { name: "Golos Text", weights: [400, 500, 600, 700] },
        code: { name: "JetBrains Mono", weights: [400, 500, 600] },
      },
      colors: {
        lightMode: {
          light: "#f5f1e8",
          lightgray: "#ddd5c5",
          gray: "#6b6357",
          darkgray: "#2c2721",
          dark: "#181512",
          secondary: "#1b7558",
          tertiary: "#a3521b",
          highlight: "rgba(27, 117, 88, 0.10)",
          textHighlight: "rgba(229, 174, 83, 0.35)",
        },
        darkMode: {
          light: "#141618",
          lightgray: "#272b30",
          gray: "#8e95a0",
          darkgray: "#ddd9d0",
          dark: "#f4f1ea",
          secondary: "#4ac292",
          tertiary: "#e6a84e",
          highlight: "rgba(74, 194, 146, 0.12)",
          textHighlight: "rgba(230, 168, 78, 0.28)",
        },
      },
    },
  },
  plugins: {
    transformers: [
      Plugin.FrontMatter(),
      Plugin.CreatedModifiedDate({
        priority: ["frontmatter", "filesystem"],
      }),
      Plugin.SyntaxHighlighting({
        theme: {
          light: "github-light",
          dark: "github-dark",
        },
        keepBackground: false,
      }),
      Plugin.ObsidianFlavoredMarkdown({ enableInHtmlEmbed: false }),
      Plugin.GitHubFlavoredMarkdown(),
      Plugin.TableOfContents(),
      Plugin.CrawlLinks({ markdownLinkResolution: "shortest" }),
      Plugin.Description(),
      Plugin.Latex({ renderEngine: "katex" }),
    ],
    filters: [Plugin.RemoveDrafts()],
    emitters: [
      Plugin.AliasRedirects(),
      Plugin.ComponentResources(),
      Plugin.ContentPage(),
      Plugin.FolderPage(),
      Plugin.TagPage(),
      Plugin.ContentIndex({
        enableSiteMap: true,
        enableRSS: true,
      }),
      Plugin.Assets(),
      Plugin.Static(),
      Plugin.Favicon(),
      Plugin.NotFoundPage(),
      Plugin.CustomOgImages(),
      ScbcHead(),
    ],
  },
}

export default config
