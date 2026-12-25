# ronin

> *Del japonés 浪人 (rōnin): samurai sin señor, que actúa por su propio juicio.*

ronin es un equipo de agentes que trabaja tus issues. Le delegas uno desde su tablero y ronin lee el código, hace el cambio, corre los tests y abre un pull request chico para que lo revises. Si algo no queda claro, pregunta. Tú decides qué se mergea.

Corre en tu máquina o en tu servidor, con Claude Code o Codex y tu propia cuenta.

![El tablero de ronin con un pull request listo para revisar: qué entrega, qué conviene mirar y cómo se verificó](docs/site/src/assets/capturas/pr-descripcion.png)

**[Documentación](https://oskr814.github.io/ronin/)** · [Qué es ronin](https://oskr814.github.io/ronin/empezar/que-es/) · [Instalar](https://oskr814.github.io/ronin/empezar/instalar/) · [Tu primer issue](https://oskr814.github.io/ronin/empezar/primer-issue/) · [Contribuir](CONTRIBUTING.md)

## Instalarlo

En tu máquina, con Linux o macOS. Hace falta Docker encendido, una cuenta de GitHub y una suscripción de Claude o de Codex. No hay que clonar el repositorio:

```bash
curl -fsSL https://github.com/Oskr814/ronin/releases/latest/download/install.sh | bash -s -- ~/ronin
~/ronin/scripts/local.sh
```

El primer comando descarga la última versión. El segundo la levanta e imprime el enlace al tablero. Ahí faltan tres cosas, en **Ajustes → Workspaces**:

1. **Crear un workspace.**
2. **Conectar GitHub,** sumar un repositorio y elegir GitHub Issues.
3. **Conectar Claude o Codex.**

`~/ronin/scripts/local.sh connections` dice si está listo o qué falta. Después, abre un issue en el tablero y elige **Delegar**.

**[La guía paso a paso](https://oskr814.github.io/ronin/empezar/instalar/)** explica cada parte y qué hacer si algo no sale.

**Para un equipo,** ronin se instala en un servidor Linux, con Tailscale para el tablero y una cuenta de GitHub o una GitHub App propia: ver [Instalar con Docker](https://oskr814.github.io/ronin/operar/docker/).

## Ver la demo, sin cuentas

La demo es un ronin completo con un GitHub simulado, un agente con guion y datos inventados. No pide cuentas ni credenciales. Sirve para conocerlo o para contribuir, y no hace falta para instalarlo. Pide Docker, Node.js 26 y pnpm 10:

```bash
git clone https://github.com/Oskr814/ronin.git && cd ronin
pnpm install
pnpm demo up     # construye la imagen; la primera vez tarda unos minutos
```

Al terminar, abre `http://localhost:3970` y entra con `persona@gmail.com` y `demo-admin-1234`. `pnpm demo down` la borra. Ver [La demo](https://oskr814.github.io/ronin/contribuir/demo/).

## Qué hace

- **Implementa issues** de GitHub, Linear o JIRA, y los divide en partes que se revisan en minutos.
- **Revisa pull requests,** también los de las personas, y atiende los comentarios.
- **Conversa sobre el código:** en el chat de cada issue o pull request se pregunta o se pide un cambio.
- **Escribe specs** e investiga un issue antes de implementarlo.
- **Levanta previews** de un pull request, para probarlo antes de mergear.
- **Explora tus aplicaciones** y propone mejoras con capturas del antes y del después.
- **Propone issues** a partir de las notas de una reunión.
- **Recibe pedidos** de quienes usan tus aplicaciones, en un portal sin cuenta de GitHub.

Algunas necesitan la instalación en un servidor: ver [Qué no hace el modo personal](https://oskr814.github.io/ronin/operar/modo-personal/#qué-no-hace).

## Antes de darle un repositorio

- **Los agentes ejecutan código.** Corren aislados dentro de los contenedores de ronin, y lo que escriben en GitHub pasa por acciones que ronin valida. El [modelo de amenazas](docs/SECURITY-MODEL.md) cuenta qué se protege y qué riesgos se aceptan.
- **Gasta la cuota** de tu cuenta de Claude o de Codex. Con tu suscripción, úsalo en tus propios proyectos; para una empresa o un servicio a terceros, conviene una API key ([qué cuenta usar](https://oskr814.github.io/ronin/operar/que-cuenta-usar/)).
- **Está en desarrollo activo.** Las [versiones](https://github.com/Oskr814/ronin/releases) se publican por fecha, y una instalación cambia de versión solo cuando se le pide.

Una vulnerabilidad se reporta [en privado](SECURITY.md), nunca en un issue.

## Cómo está hecho

TypeScript, Postgres y React. [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) cuenta la estructura, [`docs/DESIGN.md`](docs/DESIGN.md) las decisiones de cada parte y [`docs/BLOCKING.md`](docs/BLOCKING.md) cuándo se detiene y pregunta. Para cambiar algo, empieza por [`CONTRIBUTING.md`](CONTRIBUTING.md).

## Licencia

[GPL-3.0](LICENSE): se puede usar, cambiar y redistribuir, y quien redistribuya ronin o una versión cambiada tiene que hacerlo con la misma licencia y su código.
