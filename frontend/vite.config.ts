import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import {
  validateViteApiUrl,
  scanDirForDisallowedBackendHosts,
} from './vite/apiGuard.mjs';

function apiConfigGuardPlugin(mode: string): Plugin {
  return {
    name: 'finding-api-config-guard',
    configResolved(config) {
      const isProdBuild = config.command === 'build' && mode === 'production';
      const isDevServe = config.command === 'serve';
      if (!isProdBuild && !isDevServe) return;

      const env = loadEnv(mode, config.root, 'VITE_');
      // Prefer explicit process.env override if provided (e.g. CI/tests)
      const rawApiUrl =
        process.env.VITE_API_URL !== undefined
          ? process.env.VITE_API_URL
          : env.VITE_API_URL;
      const devPort = config.server?.port || 5173;

      const errors: string[] = [];
      const apiCheck = validateViteApiUrl(rawApiUrl, { isProdBuild, devPort });
      for (const w of apiCheck.warnings) {
        console.warn(`[API CONFIG WARNING] ${w}`);
      }
      errors.push(...apiCheck.errors);

      if (isProdBuild) {
        const turnstileSiteKey = (
          process.env.VITE_TURNSTILE_SITE_KEY !== undefined
            ? process.env.VITE_TURNSTILE_SITE_KEY
            : env.VITE_TURNSTILE_SITE_KEY || ''
        ).trim();
        if (!turnstileSiteKey) {
          errors.push('VITE_TURNSTILE_SITE_KEY is required for production builds.');
        }
      }

      const srcDir = path.resolve(config.root, 'src');
      const hostFindings = scanDirForDisallowedBackendHosts(srcDir);
      for (const f of hostFindings) {
        errors.push(
          `Disallowed backend host literal (${f.rule}) in src/${f.file}:${f.line}`
        );
      }

      if (errors.length > 0) {
        throw new Error(
          `${isProdBuild ? 'Production build' : 'Dev server start'} aborted — API configuration errors:\n  - ${errors.join('\n  - ')}`
        );
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  return {
    plugins: [apiConfigGuardPlugin(mode), react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    build: {
      chunkSizeWarningLimit: 1600,
    },
    server: {
      host: true,
      port: 5173,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
