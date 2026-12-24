# Escopo: somente leitores faciais (iDFace e iDFace Max)

Este projeto é o **Control-iD Facial Emulator**. A meta de "cobrir todas as rotas da Access API"
(ADR 0002) é substituída por: **cobrir tudo o que um leitor facial expõe** (iDFace V6/V8 e
iDFace Max V7/V8, com as licenças Lite/Pro) e a forma como ele conversa com o sistema externo
(Monitor, Push e Online).

- **Mocado:** a decisão de acesso, o reconhecimento facial real, o hardware (relés, câmera,
  rede). A rota existe e responde como o dispositivo.
- **Fiel (não mocado):** caminhos, métodos, campos, formatos de resposta, payloads
  dispositivo→servidor.
- **Fora de escopo, definitivamente:** catraca (`catra_*`, `open_collector`), UHF, OSDP,
  leitura biométrica digital (`new_biometric_*`, `template_*`, `bio_id`) e as linhas
  iDBlock/iDFlex/iDAccess/iDFit/iDBox. Os objetos `uhf_tags` e `catra_infos` foram removidos.

**Consequences:** "Route Gap" passa a significar apenas rota de leitor facial ainda não
implementada; o roadmap vive na issue #107.
