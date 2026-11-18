import manifest from './package.json';

export const collectorTarball = `/collector/${manifest.name}-${manifest.version}.tgz`;
export const collectorBin = manifest.name;
