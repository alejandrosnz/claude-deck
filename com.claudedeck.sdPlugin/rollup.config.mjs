import nodeResolve from '@rollup/plugin-node-resolve';
import commonjs from '@rollup/plugin-commonjs';
import typescript from '@rollup/plugin-typescript';

const isDev = process.env.NODE_ENV !== 'production';

export default {
  input: 'src/plugin.ts',
  output: {
    file: 'bin/plugin.js',
    format: 'esm',
    sourcemap: isDev,
  },
  plugins: [
    nodeResolve({ preferBuiltins: true, exportConditions: ['node'] }),
    commonjs(),
    typescript({ tsconfig: './tsconfig.json' }),
  ],
  onwarn(warning, warn) {
    if (
      warning.code === 'CIRCULAR_DEPENDENCY' &&
      (warning.ids ?? []).every((id) => id.includes('node_modules'))
    )
      return;
    warn(warning);
  },
};
