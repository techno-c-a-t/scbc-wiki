import { QuartzConfig } from "./quartz/cfg"
import * as Plugin from "./quartz/plugins"

/**
 * Quartz 4 Configuration for SCBC Wiki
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
        header: "Manrope",
        body: "Golos Text",
        code: "JetBrains Mono",
      },
      colors: {
        lightMode: {
          light: "#f7f6f2",
          lightgray: "#e7e4dc",
          gray: "#8a857b",
          darkgray: "#3a3834",
          dark: "#1d1c1a",
          secondary: "#b85d1e",
          tertiary: "#2f6f4e",
          highlight: "rgba(184, 93, 30, 0.12)",
          textHighlight: "#f6d78a88",
        },
        darkMode: {
          light: "#121418",
          lightgray: "#252932",
          gray: "#7b8291",
          darkgray: "#d6d9e0",
          dark: "#f1f3f7",
          secondary: "#e5924c",
          tertiary: "#55a87a",
          highlight: "rgba(229, 146, 76, 0.14)",
          textHighlight: "#b85d1e66",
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
    ],
  },
}

export default config
