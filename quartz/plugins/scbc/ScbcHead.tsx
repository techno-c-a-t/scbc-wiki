import { QuartzEmitterPlugin } from "../types"

/**
 * Upgrade-safe custom head tags emitter for SCBC Wiki:
 * - Declares color-scheme early to reduce FOUC (Modern Web Guidance)
 * - Sets light/dark browser theme-color
 */
export const ScbcHead: QuartzEmitterPlugin = () => ({
  name: "ScbcHead",
  async *emit() {},
  externalResources() {
    return {
      additionalHead: [
        <meta name="color-scheme" content="light dark" />,
        <meta name="theme-color" content="#f5f1e8" media="(prefers-color-scheme: light)" />,
        <meta name="theme-color" content="#141618" media="(prefers-color-scheme: dark)" />,
      ],
    }
  },
})
