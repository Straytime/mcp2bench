import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

export async function browserScript(entry) {
  const script = await build({
    entryPoints: [fileURLToPath(new URL(entry, import.meta.url))],
    bundle: true,
    loader: { '.html': 'text' },
    minify: true,
    write: false,
    target: 'es2022',
  });
  return `<script>${script.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script>`;
}
