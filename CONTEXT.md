# Control-iD Emulator Domain

The core domain language for the Control-iD Facial Emulator, covering the physical device concepts and the emulated environment.

## Language

**WebGUI**:
A interface gráfica web embarcada no próprio dispositivo, servida localmente pela leitora para administração (atualmente emulada em React).
_Avoid_: Control Panel, Dashboard, Painel Admin

**User**:
A entidade que representa uma pessoa cadastrada no equipamento com permissão de acesso ou administração.
_Avoid_: Person, Account

**WebGuiLayout**:
A moldura estrutural web embarcada (header e sidebar) servida pela leitora para abrigar e organizar a navegação entre as seções administrativas.
_Avoid_: AppShell, MasterLayout, AdminTemplate

**Admin Management Panel**:
A implementação anterior da interface administrativa web, construída sobre uma API REST própria (`/api/admin/*`) com hash router, entregue pela spec `.kiro/specs/admin-management-panel`. Seu frontend (`App.tsx`, `sections/`) foi removido do repositório por ser código órfão, não montado pela aplicação em execução; o backend REST (`/api/admin/*`) permanece registrado mas sem nenhum chamador. Distinta da WebGUI (a reescrita atual, fiel ao dispositivo físico, consumindo exclusivamente `.fcgi`).
_Avoid_: Painel Admin (ver WebGUI/_Avoid_ — essa frase hoje só deve se referir a este conceito, nunca à WebGUI), Old Panel, Legacy Panel, REST Panel

**Debug Console**:
Uma página separada da WebGUI, autenticada pela mesma sessão, que expõe Simulate (disparo de eventos de acesso simulados via `/api/simulate/*`) e Interception Log (tail ao vivo de requisições/webhooks via `/api/interception`) — ferramentas de depuração para integradores sem equivalente na leitora física, por isso deliberadamente fora do invariante de fidelidade da WebGUI.
_Avoid_: Control Panel, Admin Panel, Simulate Page

**Custom object**:
Tipo de objeto definido em tempo de execução por um integrador via `object_add.fcgi` (e `object_add_field`/`object_update_field`/`object_remove_fields`/`object_remove`), com tabela SQL própria e metadados persistidos; acessível pelas mesmas chamadas `create/load/modify/destroy/create_or_modify_objects` dos objetos nativos (o registro estático `OBJECT_REGISTRY`). Nunca pode ter o nome de um objeto ou tabela nativa.
_Avoid_: Dynamic object, User-defined table

**User_Photo**:
A fotografia biométrica facial associada a um User, persistida no armazenamento de arquivos da leitora e servida/manipulada exclusivamente através dos endpoints .fcgi.
_Avoid_: AvatarImage, ProfilePic, UserPicture

**API_Image**:
A imagem Docker puramente focada em backend, responsável exclusivamente por emular os endpoints nativos (`.fcgi`), processamento e persistência de dados. Desacoplada da entrega do frontend.
_Avoid_: Backend Container, Mono Image

**Web_Image**:
A imagem Docker contendo o pacote estático final da WebGUI servido via um proxy reverso (Nginx). Atua de forma agnóstica repassando chamadas `.fcgi` dinamicamente para o backend via proxy pass.
_Avoid_: Frontend Container, React Image

**Mono-repo Registry**:
Estratégia de publicação no Docker Hub onde imagens distintas (API e Web) habitam o exato mesmo repositório, sendo separadas e identificadas apenas pelos prefixos de suas tags (ex: `:api-latest` e `:web-latest`).
_Avoid_: Multi-repo, Split registry

**Non-root Container**:
Política de segurança aplicada às imagens Docker onde a aplicação e o container operam estritamente sem privilégios de root (`USER emulator`).
_Avoid_: Root execution, su-exec entrypoints

**Named Volumes Security**:
Comportamento esperado onde os volumes nomeados (`emulator-data`) herdam a propriedade de pastas previamente criadas e chownadas no Dockerfile, garantindo persistência sem violar a política de Non-root.

**Documented Divergence**:
Comportamento de uma rota existente que é deliberadamente simplificado em relação à Access API oficial (ex.: sem matching biométrico real), sempre registrado na seção "Documented divergences" do README.
_Avoid_: Limitation, Known issue

**Route Gap**:
Endpoint ou objeto documentado na Access API oficial **e exposto por um leitor facial (iDFace / iDFace Max)** que ainda não tem implementação no emulador — é item de backlog, não uma divergência permanente.
_Avoid_: Out of scope, Missing feature

**Device Clock**:
Relógio do dispositivo emulado: o relógio do host mais um deslocamento persistido (`set_system_time.fcgi`). Carimbos de logs de acesso, sessões e auditoria usam o Device Clock; o log de interceptação e o `updatedAt` da configuração usam o relógio do host.
_Avoid_: System time, Wall clock

**Audit Log**:
Registro das ações administrativas e do dispositivo (categorias config, api, usb, network, time, online, menu, boot, push), exportado por `export_audit_logs.fcgi`. Distinto do Access Log (eventos de acesso) e do log de interceptação (tráfego HTTP).
_Avoid_: Event log

**Device State**:
Armazenamento chave/valor do estado do dispositivo que não é configuração nem objeto: credenciais web (hash), deslocamento do relógio, servidores NTP, código OEM, senhas de recuperação e mestre.
_Avoid_: Settings, Metadata

**Config Catalog**:
Tabela única de dados (`shared/config-catalog.ts`) que define módulo, chave, tipo, padrão, faixa e modelos (iDFace / iDFace Max) de cada parâmetro de `get_configuration` / `set_configuration`. Padrões marcados `mock` quando a documentação não os informa.
_Avoid_: Config schema, Settings list

**Device Hardware**:
O estado mockado do hardware físico do dispositivo (relés/portas com fechamento automático, sensores de porta, GPIOs, mensagem na tela, buzzer, leitor HID e alarme), mantido em memória por um único módulo (`DeviceHardware`) que tanto os endpoints `.fcgi` de ação quanto a API do painel (`/api/hardware/*`) leem e alteram. Nunca é persistido nem realiza I/O de rede ou de hardware reais.
_Avoid_: Hardware layer, Device simulator

**Door state**:
Estado aberto/fechado de uma porta como o dispositivo o reporta: o do sensor de porta quando `door_sensorN_enabled`, senão o do relé. Um relé aberto por `execute_actions` fecha sozinho após `relayN_timeout`, segundo o Device Clock.
_Avoid_: Relay state (o relé é só uma das fontes)

**Alarm cause**:
Código `cause` (1–12 na linha iDFace) que `alarm_status.fcgi` e `alarm_logs` informam para a ativação do alarme: zonas 1–5, porta aberta (6), arrombamento (7), dedo de pânico (8), violação (9), cartão de pânico (10), senha de pânico (11), PIN de pânico (12).
_Avoid_: Alarm type, Alarm reason

**Monitor notification**:
Push que o dispositivo envia ao servidor configurado em `monitor.*` (`dao`, `door`, `access_photo`, `operation_mode`, `usb_drive`, `sip_call`, `user_image`, `face_template`, `card`, `pin`, `password`). Todas passam por um único módulo (`MonitorNotifier`) sobre o Push Engine, sem bloquear a requisição que as causou, e aparecem no Interception Log.
_Avoid_: Webhook (fora do contexto do Push Engine), Event

**Face template (mock)**:
Blob de 1024 bytes derivado deterministicamente do hash da imagem; não vem de reconhecimento facial real. Identidade e comparação (`match_score`) dependem só dos bytes da imagem.
_Avoid_: Biometria real, Embedding

**Enrollment**:
Cadastro remoto de face, cartão, PIN ou senha iniciado por `remote_enroll`; a captura que uma pessoa faria no equipamento é injetada pelo painel de controle (`/api/enrollment/complete`).
_Avoid_: Cadastro automático

**Camera**:
Câmera mockada do dispositivo: calibração sobre o Device Clock, último snapshot (JPEG de fábrica ou imagem injetada) e capturas de tela.
_Avoid_: Stream, Vídeo
