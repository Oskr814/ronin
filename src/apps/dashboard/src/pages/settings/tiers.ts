// The three levels of #739, as the dashboard names them (platform/config/tiers.ts).
export type Tier = 'fast' | 'normal' | 'deep';
export const TIER_NAME: Record<Tier, string> = { fast: 'Rápido', normal: 'Normal', deep: 'Profundo' };
export const TIER_HELP: Record<Tier, string> = {
  fast: 'Un sí o no, clasificar unas líneas, alguien esperando en la página.',
  normal: 'Leer y escribir lo que ya está decidido: un resumen, datos, una lista.',
  deep: 'Leer código para decidir o cambiarlo, y revisarlo: el pedido, el plan, implementar, la review.',
};
