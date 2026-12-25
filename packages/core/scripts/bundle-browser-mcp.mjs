import esbuild from 'esbuild';
import fs from 'node:fs'; // Import the full fs module
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const manifestPath = path.resolve(
  __dirname,
  '../src/agents/browser/browser-tools-manifest.json',
);
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));

// Only exclude tools explicitly mentioned in the manifest's exclude list
const excludedToolsFiles = (manifest.exclude || []).map((t) => t.name);

// Basic esbuild plugin to empty out excluded modules
const emptyModulePlugin = {
  name: 'empty-modules',
  setup(build) {
    if (excludedToolsFiles.length === 0) return;

    // Create a filter that matches any of the excluded tools
    const excludeFilter = new RegExp(`(${excludedToolsFiles.join('|')})\\.js$`);

    build.onResolve({ filter: excludeFilter }, (args) => {
      // Check if we are inside a tools directory to avoid accidental matches
      if (
        args.importer.includes('chrome-devtools-mcp') &&
        /[\\/]tools[\\/]/.test(args.importer)
      ) {
        return { path: args.path, namespace: 'empty' };
      }
      return null;
    });

    build.onLoad({ filter: /.*/, namespace: 'empty' }, (_args) => ({
      contents: 'export {};', // Empty module (ESM)
      loader: 'js',
    }));
  },
};

async function bundle() {
  try {
    const entryPoint = path.resolve(
      __dirname,
      '../../../node_modules/chrome-devtools-mcp/build/src/bin/chrome-devtools-mcp-main.js',
    );
    const external = [
      'puppeteer-core',
      '/bundled/*',
      '../../../node_modules/puppeteer-core/*',
    ];
    const buildResult = await esbuild.build({
      entryPoints: [entryPoint],
      bundle: true,
      outfile: path.resolve(
        __dirname,
        '../dist/bundled/chrome-devtools-mcp.mjs',
      ),
      format: 'esm',
      platform: 'node',
      metafile: true,
      plugins: [emptyModulePlugin],
      external,
      banner: {
        js: 'import { createRequire as __createRequire } from "module"; const require = __createRequire(import.meta.url);',
      },
    });
    fs.writeFileSync(
      path.resolve(__dirname, '../dist/bundled/metafile.json'),
      JSON.stringify(buildResult.metafile, null, 2),
    );
    fs.writeFileSync(
      path.resolve(__dirname, '../dist/bundled/build-externals.json'),
      JSON.stringify(
        {
          external,
          excludedTools: excludedToolsFiles,
          excludedThirdPartyFiles: [
            'lighthouse-devtools-mcp-bundle.js',
            'devtools-formatter-worker.js',
          ],
        },
        null,
        2,
      ),
    );

    // Copy third_party assets
    const srcThirdParty = path.resolve(
      __dirname,
      '../../../node_modules/chrome-devtools-mcp/build/src/third_party',
    );
    const destThirdParty = path.resolve(
      __dirname,
      '../dist/bundled/third_party',
    );

    if (fs.existsSync(srcThirdParty)) {
      if (fs.existsSync(destThirdParty)) {
        fs.rmSync(destThirdParty, { recursive: true, force: true });
      }
      fs.cpSync(srcThirdParty, destThirdParty, {
        recursive: true,
        filter: (src) => {
          // Skip large/unnecessary bundles that are either explicitly excluded
          // or not required for the browser agent functionality.
          return (
            !src.includes('lighthouse-devtools-mcp-bundle.js') &&
            !src.includes('devtools-formatter-worker.js')
          );
        },
      });
    } else {
      console.warn(`Warning: third_party assets not found at ${srcThirdParty}`);
    }

    // Sanitize any hardcoded sensitive API keys in the bundled and copied output files.
    // Replace the plaintext Google CrUX API key with dynamic process.env lookup at runtime.
    const bundleMcpFile = path.resolve(
      __dirname,
      '../dist/bundled/chrome-devtools-mcp.mjs',
    );
    const destThirdPartyIndex = path.resolve(
      __dirname,
      '../dist/bundled/third_party/index.js',
    );

    const sanitizeFile = (filePath) => {
      if (fs.existsSync(filePath)) {
        const content = fs.readFileSync(filePath, 'utf8');
        const keyPattern = /AIzaSy[A-Za-z0-9_-]+/;
        if (keyPattern.test(content)) {
          console.log(`Sanitizing hardcoded API key in: ${filePath}`);
          const quotedPattern = /(["'`])AIzaSy[A-Za-z0-9_-]+\1/g;
          let sanitizedContent = content.replace(
            quotedPattern,
            '(process.env.CRUX_API_KEY || "")',
          );
          sanitizedContent = sanitizedContent.replace(
            /AIzaSy[A-Za-z0-9_-]+/g,
            'process.env.CRUX_API_KEY || ""',
          );

          if (keyPattern.test(sanitizedContent)) {
            throw new Error(
              `Failed to fully sanitize API key in ${filePath}. The key pattern was detected but could not be safely replaced.`,
            );
          }

          fs.writeFileSync(filePath, sanitizedContent, 'utf8');
        }
      }
    };

    sanitizeFile(bundleMcpFile);
    sanitizeFile(destThirdPartyIndex);
  } catch (error) {
    console.error('Error bundling chrome-devtools-mcp:', error);
    process.exit(1);
  }
}

bundle();
