# ronin

> *Del japonés 浪人 (rōnin): samurai sin señor, que actúa por su propio juicio.*

ronin es un equipo de agentes que trabaja tus issues. Le delegas uno desde su tablero y ronin lee el código, hace el cambio, corre los tests y abre un pull request chico para que lo revises. Si algo no queda claro, pregunta. Tú decides qué se mergea.

Corre en tu máquina o en tu servidor, con Claude Code o Codex y tu propia cuenta.

![El tablero de ronin con un pull request listo para revisar: qué entrega, qué conviene mirar y cómo se verificó](docs/site/src/assets/capturas/pr-descripcion.png)

**[Documentación](https://oskr814.github.io/ronin/)** · [Qué es ronin](https://oskr814.github.io/ronin/empezar/que-es/) · [Tu primer issue](https://oskr814.github.io/ronin/empezar/primer-issue/) · [Contribuir](CONTRIBUTING.md)

## Probarlo en unos minutos

La demo es un ronin completo con un GitHub simulado, un agente con guion y datos inventados. No pide cuentas ni credenciales. Hace falta Docker, Node.js 26 y pnpm 10:

```bash
git clone https://github.com/Oskr814/ronin.git && cd ronin
pnpm install
pnpm demo up     # construye la imagen; la primera vez tarda unos minutos
```

Al terminar, abre `http://localhost:3970` y entra con `persona@gmail.com` y `demo-admin-1234`. `pnpm demo down` la borra. Ver [La demo](https://oskr814.github.io/ronin/contribuir/demo/).

## Usarlo en tus repositorios

| | Para quién | Qué hace falta |
|---|---|---|
| [**Modo personal**](https://oskr814.github.io/ronin/operar/modo-personal/) | Una persona, en su máquina | Docker y una cuenta de Claude o de Codex |
| [**Con Docker, en un servidor**](https://oskr814.github.io/ronin/operar/docker/) | Un equipo | Una máquina Linux, Tailscale para el tablero y una cuenta de GitHub o una GitHub App para ronin |

El modo personal arranca con dos comandos, sin clonar el repositorio. El primero descarga la última versión, y el segundo la levanta e imprime el enlace al tablero y los pasos que faltan:

```bash
curl -fsSL https://raw.githubusercontent.com/Oskr814/ronin/main/scripts/install.sh | bash -s -- ~/ronin
~/ronin/scripts/local.sh
```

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
