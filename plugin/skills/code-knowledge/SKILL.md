---
name: code-knowledge
description: Lee y completa la bitácora del repo en una corrida que cambia código — dónde está cada cosa, cómo se conecta y cómo se prueba — para no buscar en el código de cero. Úsala cuando la corrida de ronin dice que tiene la bitácora del repo.
---

# La bitácora en una corrida que cambia código

La bitácora es lo que aprendieron corridas anteriores de ronin sobre este repo: las del portal, las de las previews y las que cambian código, como esta. La guarda ronin, fuera del repo, y se lee y se escribe solo con dos acciones: `ronin-act knowledge.show` y `ronin-act knowledge.learn`. Es una pista para saber dónde mirar, no la verdad: el código de este checkout manda.

Hay una bitácora del repo (`"repo"`) y una por cada app de `ronin.app.json` (con el nombre de la app). Cada una tiene entradas con id:

- **Zonas** (`Z1`, `Z2`…): una parte del código, como un módulo, un servicio o un paquete. Dice qué hace, sus archivos de entrada, con qué se conecta (endpoints, entidades, eventos, otras zonas) y cómo se prueba: qué tests, con qué comando y qué servicios necesita.
- **Pantallas** (`S1`…), solo en la de una app: la ruta, sus componentes, endpoints y entidades.
- **Trampas** (`T1`…): lo que costó y cómo se resuelve. Por ejemplo, un hook de pre-commit que necesita algo instalado, o un test que solo pasa con un servicio arriba.
- **Pedidos resueltos:** los del portal que ya se mergearon, con los archivos que tocaron.

## Antes de buscar en el código

1. **Mira el índice:** `ronin-act knowledge.show`. Devuelve el índice de la bitácora del repo y el de cada app que toca el PR, y en `otras`, las apps que no toca. El índice de una de esas, si lo necesitas: `ronin-act knowledge.show --bitacora <app>`.
2. **Abre lo que sirve:** si una entrada habla de lo que vas a tocar o de cómo probarlo, pide su detalle con `ronin-act knowledge.show --json '{"bitacora": "<repo o app>", "ids": ["Z2", "T1"]}'`, y lee esos archivos para confirmarlo en lugar de buscar en todo el repo.
3. **Lo marcado «a verificar»** se basa en archivos que cambiaron desde que se escribió: confírmalo en este checkout antes de usarlo.

Si la bitácora está vacía o no tiene lo que buscas, busca en el código como siempre.

## Antes de result.report

Deja lo que te costó encontrar, para que la próxima corrida no lo busque. Una llamada por bitácora:

```
ronin-act knowledge.learn --json-file <archivo fuera del checkout>
```

```
{"bitacora": "repo" | "<app>",
 "usadas": ["<id de cada entrada que te sirvió>"],
 "zonas": [{"id": "<el de la bitácora, si ya estaba>", "nombre": "<cómo se llama, en corto>", "resumen": "<qué hace y dónde empieza, una o dos oraciones>", "archivos": ["<los archivos en los que se basa, relativos a la raíz del checkout>"], "conecta": ["<endpoint, entidad, evento u otra zona>"], "tests": "<qué tests la cubren, con qué comando y qué servicios>"}],
 "pantallas": [{"id": "<si ya estaba>", "ruta": "<la ruta en la app>", "nombre": "<la pantalla>", "componentes": ["<archivo>"], "endpoints": ["<método y ruta>"], "entidades": ["<entidad>"], "archivos": ["<archivo>"]}],
 "trampas": [{"id": "<si ya estaba>", "texto": "<lo que costó y cómo se resuelve, una o dos oraciones>", "archivos": ["<archivo>"]}],
 "borrar": ["<id de cada entrada que resultó estar mal>"]}
```

- **Dónde va cada cosa:** lo que es de una app (sus pantallas y las zonas que viven en su carpeta) va en la bitácora de esa app. Lo demás va en la del repo: una API o un paquete compartido, los hooks, cómo correr los tests.
- **Solo lo que costó:** una zona que tuviste que rastrear por varios archivos, un comando de tests que no era obvio, una trampa que te hizo perder tiempo. No copies lo que dicen el CLAUDE.md o el AGENTS.md del repo ni lo que se ve con abrir un archivo.
- **Corrige en lugar de duplicar:** si una entrada que ya estaba resultó incompleta, escríbela de nuevo con su id. Si estaba mal, ponla en `borrar`.
- **Si no aprendiste nada nuevo,** igual manda `usadas` con lo que te sirvió: así esas entradas no se borran por falta de uso.
- **Nunca** pongas en la bitácora a las personas: ni nombres, correos o datos de clientes, ni el texto de un comentario o de un pedido. Describe el código.

Lo que escribes se basa en el commit con el que empezó esta corrida: lo que el PR cambió queda «a verificar» para las demás hasta que se mergee. Si una acción se rechaza, el mensaje dice por qué: corrígelo y vuelve a llamarla. Que no se pueda guardar no detiene tu trabajo.
