declare module 'path-browserify' {
  import path from 'node:path';
  export const { basename, dirname, extname, join, normalize, relative, resolve, sep, posix }: typeof path.posix;
  export default path.posix;
}
