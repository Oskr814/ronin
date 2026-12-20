import { describe, expect, it } from 'vitest';
import { missingVars } from '../preview/missing-vars.js';
import { missingVarsIn, renderPreviewFailed } from '../preview/replies.js';

// The variables a failed app says it lacks (#1162), as the tools say it.

describe('missingVars', () => {
  it.each([
    ['error while interpolating services.api.environment.[]: required variable STRIPE_API_KEY is missing a value: falta'],
    ['Error: Missing required environment variable: STRIPE_API_KEY'],
    ['error: Environment variable not found: STRIPE_API_KEY.'],
    ['Error: STRIPE_API_KEY is required'],
    ['The environment variable STRIPE_API_KEY is not set'],
    ['STRIPE_API_KEY must be set'],
    ["❌ Invalid environment variables: { STRIPE_API_KEY: [ 'Required' ] }"],
    ['Falta la variable STRIPE_API_KEY'],
  ])('reads it in «%s»', (text) => {
    expect(missingVars(text)).toEqual(['STRIPE_API_KEY']);
  });

  it.each([
    ['Error: Cannot find module ./env'],
    ['ERR_MODULE_NOT_FOUND: el paquete no está'],
    ['http://127.0.0.1:4100 no respondió en 120s'],
    ['el puerto is required'],
    ['DOCKER_HOST is not set'],
  ])('reads none in «%s»', (text) => {
    expect(missingVars(text)).toEqual([]);
  });

  it('names each once, and the tablero reads them back from what ronin said', () => {
    // Arrange
    const missing = missingVars('API_KEY is required\nAPI_KEY is required\nDB_URL is not defined');
    const error = Object.assign(new Error('la aplicación no levantó'), { missing });

    // Act
    const said = renderPreviewFailed(error);

    // Assert
    expect(missingVarsIn(said)).toEqual(['API_KEY', 'DB_URL']);
    expect(missingVarsIn(renderPreviewFailed(new Error('la aplicación no levantó')))).toEqual([]);
  });
});
