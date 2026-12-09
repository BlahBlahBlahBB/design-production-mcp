declare module 'pngjs' {
  interface Raster {
    width: number;
    height: number;
    data: Buffer;
  }
  export const PNG: {
    sync: {
      read(source: Buffer): Raster;
      write(raster: Raster): Buffer;
    };
  };
}
