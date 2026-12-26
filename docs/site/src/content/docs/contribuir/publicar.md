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
3. si las dos pasan, las publica con un solo tag y firma de dónde salieron;
4. deja la release en borrador, con el instalador (`install.sh`) adjunto y firmado.

Las instalaciones ven la versión cuando se publica esa release: es la que miran para saber cuál es la última.

Una versión no cambia después de publicada: para corregir algo, se publica otra. No hay `latest`, así que ninguna instalación cambia de versión sin pedirlo.

### Lo que no cambió no se descarga otra vez

Una imagen son capas, y una instalación solo descarga las que no tiene. Por eso cada versión toma de la anterior las que no cambiaron, de una caché en GHCR por arquitectura (`:cache-amd64` y `:cache-arm64`, que no son versiones). Si solo cambió el código, son unos 4 MB de 390.

Lo que viene de Debian (Chromium, `git`) y `gh` se renueva en la primera versión de cada semana, para traer sus arreglos de seguridad: esa pesa unos 230 MB. Para renovarlo antes, se borran esas dos etiquetas en GHCR y se publica otra versión.

## Publicar la release

El borrador está en [Releases](https://github.com/Oskr814/ronin/releases), con su texto listo: la lista de pull requests desde la versión anterior, que genera GitHub. No se le agrega nada a mano. Se revisa que esté el instalador, y *Publish release*.

Cada línea es el título de un pull request, y por eso los títulos siguen [una regla](https://github.com/Oskr814/ronin/blob/main/CONTRIBUTING.md#el-título). Uno con `!` (`feat!: …`) pide hacer algo al actualizar, y sus pasos están en ese pull request.

El instalador tiene que estar adjunto antes de publicarla. Si falta, el comando de instalación deja de funcionar, porque lo toma de la última release.

### Que no se pueda cambiar después

En **Settings → General**, en la sección *Releases*, *Enable release immutability* bloquea los archivos y el tag de cada release al publicarla. Vale para las que se publiquen desde entonces. El título y el texto se pueden seguir corrigiendo.

## Comprobar de dónde salió

La atestación dice qué commit y qué workflow construyeron la imagen. Hace falta una versión reciente de `gh`, que tenga `gh attestation`:

```bash
gh attestation verify oci://ghcr.io/oskr814/ronin:v2026.12.24-1 --repo Oskr814/ronin
```

Los scripts la comprueban solos al descargar una versión, si la máquina tiene ese `gh` con la sesión iniciada. Para el instalador, ver [Comprobar el instalador](/ronin/operar/docker/#comprobar-el-instalador).

## Probar sin publicar

Un pull request que cambia `publish.yml` o `scripts/check-image.sh` construye y prueba las dos imágenes, sin publicarlas. También se puede correr a mano desde **Actions → Publish**. En tu máquina:

```bash
docker build -t ronin:prueba .
scripts/check-image.sh ronin:prueba
```
