import { describe, expect, it } from 'vitest';
import { composeVars, markerEnv, maskError, maskVars, passVars, reservedVar, stepEnv } from '../app/vars.js';

// The variables of a preview (#1162): what ronin writes has their names,
// and what it reads back, none of their values.

const VALUE = 'valor-reconocible-7f3a9';

describe('a compose file with variables', () => {
  it('refers to them by name, in the services built from the repository and where one is already named', () => {
    // Arrange: as docker resolved it, with a marker where each value goes.
    const { API_TOKEN: marker } = markerEnv(['API_TOKEN', 'OTHER']);
    const resolved = {
      services: {
        api: { build: { context: '/repo', args: { TOKEN: marker } }, environment: { KEY: `pre-${marker}`, PORT: '3000' } },
        worker: { image: 'worker', environment: { API_TOKEN: 'de-ejemplo' } },
        db: { image: 'postgres' },
      },
    };

    // Act
    const passed = passVars(resolved, ['API_TOKEN', 'OTHER']);

    // Assert
    const token = '${RONIN_APP_VAR_API_TOKEN-}';
    expect(passed.services).toEqual({
      api: {
        build: { context: '/repo', args: { TOKEN: token } },
        environment: { KEY: `pre-${token}`, PORT: '3000', API_TOKEN: token, OTHER: '${RONIN_APP_VAR_OTHER-}' },
      },
      worker: { image: 'worker', environment: { API_TOKEN: token } },
      db: { image: 'postgres' },
    });
  });

  it('tells apart a name that another one starts with', () => {
    // Arrange
    const names = ['A', 'A__B'];
    const { A__B: marker } = markerEnv(names);

    // Act
    const passed = passVars({ services: { api: { image: 'x', environment: { K: marker } } } }, names);

    // Assert
    expect(passed.services.api.environment.K).toBe('${RONIN_APP_VAR_A__B-}');
  });

  it('refuses one used where its value would go past what is checked', () => {
    // Arrange
    const { DIR } = markerEnv(['DIR']);
    const resolved = { services: { api: { image: 'x', volumes: [{ type: 'bind', source: `/repo/${DIR}` }] } } };

    // Act & Assert
    expect(() => passVars(resolved, ['DIR'])).toThrow('usa DIR fuera de `environment`');
  });

  it("gives docker's CLI none under a name it reads itself", () => {
    // Act
    const env = composeVars({ DOCKER_HOST: 'tcp://otro', LD_PRELOAD: '/x.so' });

    // Assert
    expect(Object.keys(env)).toEqual(['RONIN_APP_VAR_DOCKER_HOST', 'RONIN_APP_VAR_LD_PRELOAD']);
  });
});

describe("a step's environment", () => {
  it("has a person's variable over a fixed one of the manifest, never over one of ronin's", () => {
    // Arrange
    const templates = { FLAG: 'false', API_URL: 'http://127.0.0.1:{{port.api}}' };
    const rendered = { FLAG: 'false', API_URL: 'http://127.0.0.1:4100' };

    // Act
    const env = stepEnv(templates, rendered, { FLAG: 'true', API_URL: 'https://otra.example.com', PATH: '/x', NEW: 'uno' });

    // Assert
    expect(env).toEqual({ FLAG: 'true', API_URL: 'http://127.0.0.1:4100', NEW: 'uno' });
  });

  it.each(['PATH', 'HOME', 'DOCKER_HOST', 'COMPOSE_FILE', 'LD_PRELOAD', 'RONIN_CONNECTIONS_KEY', 'CI'])('%s is ronin’s', (name) => {
    expect(reservedVar(name)).toBe(true);
  });
});

describe('masking', () => {
  it.each([
    ['as it is', VALUE],
    ['in JSON', JSON.stringify({ k: 'con "comillas" y más' })],
    ['in a URL', `https://example.com/?k=${encodeURIComponent('con "comillas" y más')}`],
    ['in base64', Buffer.from(VALUE).toString('base64')],
    ['one line of several', 'segunda-línea-secreta'],
  ])('takes a value out %s', (_, printed) => {
    // Arrange
    const vars = { TOKEN: VALUE, QUOTED: 'con "comillas" y más', KEY: 'primera-línea-secreta\nsegunda-línea-secreta' };

    // Act
    const masked = maskVars(`antes ${printed} después`, vars);

    // Assert
    expect(masked).toMatch(/\[\w+ oculto\]/);
    for (const value of [VALUE, 'comillas', 'segunda-línea', Buffer.from(VALUE).toString('base64')]) expect(masked).not.toContain(value);
    expect(masked).toMatch(/^antes .* después$/);
  });

  it('leaves the short ones, which are in any text', () => {
    expect(maskVars('puerto 3000, true', { PORT: '3000', FLAG: 'true' })).toBe('puerto 3000, true');
  });

  it('takes them out of an error, its stack included', () => {
    // Arrange
    const error = new Error(`"pnpm build" salió con código 1\nTOKEN=${VALUE}`);

    // Act
    const masked = maskError(error, { TOKEN: VALUE }) as Error;

    // Assert
    expect(masked.message).toBe('"pnpm build" salió con código 1\nTOKEN=[TOKEN oculto]');
    expect(`${masked.stack}${String(masked.cause)}`).not.toContain(VALUE);
  });
});
