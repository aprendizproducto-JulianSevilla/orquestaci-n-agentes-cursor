const MINIMO = [22, 13, 0] as const;

export function versionNodeValida(version: string): boolean {
  const coincidencia = /^v(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!coincidencia) {
    return false;
  }
  const actual = [Number(coincidencia[1]), Number(coincidencia[2]), Number(coincidencia[3])] as const;
  for (let indice = 0; indice < MINIMO.length; indice += 1) {
    if (actual[indice] > MINIMO[indice]) {
      return true;
    }
    if (actual[indice] < MINIMO[indice]) {
      return false;
    }
  }
  return true;
}

export function exigirNode(version: string = process.version): void {
  if (!versionNodeValida(version)) {
    throw new Error(`Node.js ${version} no cumple el mínimo 22.13.0. Instala Node.js 22.13.0 o superior.`);
  }
}
