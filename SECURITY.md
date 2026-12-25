# Seguridad

## Reportar una vulnerabilidad

**No abras un issue ni un pull request:** los puede leer cualquiera. Usa el [formulario privado](https://github.com/Oskr814/ronin/security/advisories/new) de GitHub (*Security → Report a vulnerability*), que solo lee quien mantiene el repositorio.

Ayuda que el reporte diga:

- qué se puede hacer y qué hace falta para lograrlo: una cuenta del tablero, una del portal, escribir en un issue, estar en la red;
- los pasos para reproducirlo, si se puede en [la demo](https://oskr814.github.io/ronin/contribuir/demo/), que no usa credenciales reales;
- el commit o la versión donde lo viste, y cómo está instalado ronin.

No incluyas tokens, contraseñas ni datos de otras personas, tampoco en una captura.

## Qué esperar

ronin lo mantiene una persona, sin un plazo de respuesta garantizado. El reporte se contesta en el mismo formulario. Si se confirma, el arreglo se publica en `main` junto con un aviso, con crédito para quien lo encontró, si lo quiere. Hasta entonces, se pide no contarlo en público.

No hay recompensas.

## Instalar desde el origen

- El instalador se descarga solo de `https://github.com/Oskr814/ronin/`. Una guía que apunta a otra dirección no es de este repositorio, aunque el comando se parezca.
- Nunca pide `sudo`, una contraseña ni un token.
- Se puede [comprobar antes de correrlo](https://oskr814.github.io/ronin/operar/docker/#comprobar-el-instalador): cada release lo lleva firmado.

Si encuentras una guía o una copia que se hace pasar por ronin, repórtala por el mismo formulario.

## Versiones con soporte

Solo `main`. Los arreglos no se llevan a versiones anteriores.

## Qué cuenta como vulnerabilidad

El [modelo de amenazas](docs/SECURITY-MODEL.md) dice qué se protege, quién está del otro lado y qué riesgos se aceptan a sabiendas. Interesa sobre todo:

- que un texto de afuera (un issue, un comentario, un pedido del portal) haga que un agente haga algo que nadie pidió;
- que una corrida lea credenciales, u otra corrida o repositorio que no le toca;
- que alguien vea o haga en el tablero, el portal o una preview algo que su cuenta no permite;
- que un secreto termine en un log, un prompt o un pull request.

Una vulnerabilidad de Claude Code, Codex, GitHub u otra herramienta que usa ronin se reporta a quien la mantiene. Si ronin la vuelve peor, también interesa aquí.
