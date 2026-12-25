---
title: "Publicar una versión"
description: "Un tag con la fecha construye la imagen de ronin para Intel y ARM, la prueba y la publica en GHCR."
---

Una versión de ronin es una imagen de Docker en `ghcr.io/oskr814/ronin`, con el nombre de su tag: la fecha y el número de versión de ese día, como `v2026.12.24-1`. La publica el workflow [`publish.yml`](https://github.com/Oskr814/ronin/blob/main/.github/workflows/publish.yml) al subir el tag.

Una instalación nueva descarga la última, y pasa a otra solo cuando se le pide: ver [Docker](/ronin/operar/docker/) y [Modo personal](/ronin/operar/modo-personal/#actualizar).

## Publicarla

La decide quien mantiene el repositorio, desde `main` y con el CI en verde:

```bash
git fetch origin
git tag v2026.12.24-1 origin/main
git push origin v2026.12.24-1
```

El workflow:

1. comprueba que el tag tenga ese formato, que esté en `main` y que la versión no se haya publicado antes;
2. construye la imagen en una máquina Intel y en una ARM, y corre en cada una `scripts/check-image.sh`: sus herramientas, la descarga de Claude Code y Codex, el navegador y las licencias;
3. si las dos pasan, las publica con un solo tag y firma de dónde salieron.

La release va cuando el workflow terminó: es la que miran las instalaciones para saber cuál es la última.

Una versión no cambia después de publicada: para corregir algo, se publica otra. No hay `latest`, así que ninguna instalación cambia de versión sin pedirlo.

## Contar qué cambió

Con la imagen publicada, se crea la [release](https://github.com/Oskr814/ronin/releases) de ese tag. Lleva dos o tres líneas escritas a mano, con lo importante y los pasos que haya que hacer al actualizar, y debajo la lista de pull requests desde la versión anterior:

```bash
gh release create v2026.12.26-1 --verify-tag \
  --notes "Lo importante de esta versión" \
  --generate-notes --notes-start-tag v2026.12.24-1
```

Sin `--notes-start-tag`, GitHub elige solo desde qué versión contar.

## Comprobar de dónde salió

La atestación dice qué commit y qué workflow construyeron la imagen. Hace falta una versión reciente de `gh`, que tenga `gh attestation`:

```bash
gh attestation verify oci://ghcr.io/oskr814/ronin:v2026.12.24-1 --repo Oskr814/ronin
```

## Probar sin publicar

Un pull request que cambia `publish.yml` o `scripts/check-image.sh` construye y prueba las dos imágenes, sin publicarlas. También se puede correr a mano desde **Actions → Publish**. En tu máquina:

```bash
docker build -t ronin:prueba .
scripts/check-image.sh ronin:prueba
```
