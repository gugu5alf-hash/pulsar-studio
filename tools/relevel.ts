// Nivela una biblioteca ya construida (volumen por sonoridad y silencio inicial, ver levels.ts).
// Uso: npx rolldown tools/relevel.ts -o relevel.mjs -p node && node relevel.mjs <carpeta-biblioteca> [id,id…]
import { levelLibrary } from './levels';
await levelLibrary(process.argv[2] ?? 'instruments', process.argv[3]?.split(','));
