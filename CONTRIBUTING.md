# Contribuir a ronin

Gracias por el interés. Se puede ayudar reportando un error, proponiendo una mejora, corrigiendo la documentación o con código. El proyecto está en español: los issues, los pull requests y la documentación. El código va en inglés.

Al participar aceptas el [código de conducta](CODE_OF_CONDUCT.md). **Una vulnerabilidad no va en un issue:** se reporta [en privado](SECURITY.md).

## Antes de escribir código

- **Un arreglo chico** (un error claro, un texto, la documentación) puede ir directo en un pull request.
- **Todo lo demás empieza en un issue,** para acordar qué se hace antes de que le dediques tiempo. Si cambia la interfaz, el issue lleva un boceto o una captura de cómo quedaría.
- Para empezar, busca los issues con el label [`good first issue`](https://github.com/Oskr814/ronin/labels/good%20first%20issue).

## Levantarlo

Hace falta Node.js 26, pnpm 10 y Docker con Compose.

```bash
git clone https://github.com/Oskr814/ronin.git && cd ronin
pnpm install
pnpm demo up
```

[La demo](https://oskr814.github.io/ronin/contribuir/demo/) es un ronin completo en `http://localhost:3970`, con un GitHub simulado, un agente con guion y datos inventados. No pide cuentas ni credenciales, y `pnpm demo down` la borra.

## Probar un cambio

```bash
pnpm format      # Prettier
pnpm typecheck
pnpm lint
pnpm test        # levanta un Postgres descartable con Docker
pnpm build
```

El CI corre de eso lo que el cambio puede romper: nada si solo cambia la documentación, y todos los tests de la interfaz (`src/ui` y las aplicaciones web) o los del servidor solo si cambia esa parte. De la otra corren los que usan algo de lo que cambió. Lo decide `scripts/ci-scope.sh`. Mientras trabajas, `pnpm test <archivo o carpeta>` corre solo esa parte.

## Las convenciones

Están en [`AGENTS.md`](AGENTS.md), que siguen igual las personas y los agentes. Lo que más se usa:

- **El repositorio es público:** ningún correo, dirección interna, secreto ni dato real en el código, los ejemplos o las capturas.
- **El código en inglés;** lo que lee la gente, en español y con [el mismo tono](AGENTS.md#el-tono).
- **Un archivo, una cosa:** hasta 400 líneas un `.tsx` y 500 un `.ts`. Ver [Ordenar el código](https://oskr814.github.io/ronin/contribuir/codigo/).
- **La interfaz se mira también en el teléfono,** a 360–412 px de ancho.
- **La documentación va en el mismo pull request** que el cambio. Ver [Documentar un cambio](https://oskr814.github.io/ronin/contribuir/documentacion/).

## El pull request

- Sale de una rama de tu fork y va contra `main`.
- Resuelve una sola cosa y se puede revisar en minutos. Si es grande, se divide en partes.
- La descripción dice qué cambia, qué conviene revisar y cómo se verificó, también lo que quedó sin probar.
- El título es la línea que se lee en la release: ver [El título](#el-título).
- **Si lo escribió un agente, está bien:** revísalo antes de abrirlo. Respondes tú por el cambio.
- El CI de un colaborador externo arranca cuando alguien lo aprueba, así que puede tardar.

Para mergear hacen falta los checks en verde y la aprobación de quien mantiene el repositorio.

### El título

El texto de cada [release](https://github.com/Oskr814/ronin/releases) es la lista de pull requests que genera GitHub, sin nada escrito a mano. Por eso el título tiene que entenderse solo, sin abrir el pull request:

- **Empieza con el tipo:** `feat:` algo nuevo, `fix:` un arreglo, `docs:` la documentación, `chore:` lo demás.
- **Dice qué cambia para quien usa ronin,** no qué se tocó en el código. «fix: restaurar un respaldo no deja tablas de otra versión», no «fix: cambiar restore.sh».
- **Termina con el issue,** si tiene uno: `(#123)`.
- **Si al actualizar hay que hacer algo a mano,** el tipo lleva `!` (`feat!: …`) y la descripción dice los pasos en una sección «Al actualizar».

El título se puede corregir hasta que se publica la versión que lo incluye. El check `title` avisa si no sigue este formato, sin impedir el merge.

## La licencia

ronin usa la [GPL-3.0](LICENSE). Lo que contribuyes se publica con esa misma licencia.
