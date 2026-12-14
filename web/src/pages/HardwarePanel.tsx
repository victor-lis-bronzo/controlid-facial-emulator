import { useCallback, useEffect, useState } from 'react';
import { useFcgi } from '../hooks/useFcgi.ts';

interface HardwareState {
  doors: { id: number; open: boolean; relay_open: boolean; sensor_open: boolean }[];
  sec_boxes: { id: number | string; open: boolean }[];
  gpios: { index: number; name: string; value: number; idle: number }[];
  screen: { message: string | null; last_message: string | null };
  buzzer: { active: boolean; total_calls: number };
  alarm: { active: boolean; cause: number };
  rfid_module: string;
  hid_last_card: { csn?: string; pac?: string; bits?: number } | null;
  wiegand_last_read: { card_read_value?: string | number; facility_code?: number } | null;
  connection_result: boolean;
}

const ALARM_CAUSES: [number, string][] = [
  [1, 'Zona 1'],
  [2, 'Zona 2'],
  [3, 'Zona 3'],
  [4, 'Zona 4'],
  [5, 'Zona 5'],
  [6, 'Porta aberta além do tempo'],
  [7, 'Porta arrombada'],
  [8, 'Pânico (digital)'],
  [9, 'Tamper'],
  [10, 'Pânico (cartão)'],
  [11, 'Pânico (senha)'],
  [12, 'Pânico (PIN)'],
];

const RFID_MODULES = ['mifare', 'ASK', 'HID'];

const button =
  'rounded-lg border border-line px-3 py-1.5 text-sm font-semibold text-ink hover:bg-surface-2 disabled:opacity-50 transition-colors';
const input =
  'rounded-lg border border-line bg-surface-2 px-3 py-1.5 text-sm text-ink focus:border-focus focus:outline-none focus:ring-1 focus:ring-focus';
const label = 'block text-xs font-semibold uppercase tracking-wider text-ink mb-1';

export function HardwarePanel() {
  const { fcgiFetch } = useFcgi();
  const [state, setState] = useState<HardwareState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [alarmCause, setAlarmCause] = useState(6);
  const [card, setCard] = useState({ csn: '', pac: '', bits: '26' });
  const [wiegand, setWiegand] = useState({ value: '', bits: '26', facility: '' });

  const load = useCallback(async () => {
    try {
      setError(null);
      setState(await fcgiFetch<HardwareState>('/api/hardware/state'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar o hardware simulado');
    }
  }, [fcgiFetch]);

  useEffect(() => {
    void load();
  }, [load]);

  const send = async (path: string, body: Record<string, unknown>) => {
    try {
      setBusy(true);
      setError(null);
      setNotice(null);
      const result = await fcgiFetch<{ triggered?: boolean; reason?: string } | undefined>(path, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      // The alarm answers 200 with `triggered: false` when it cannot fire (zone or flag off, already active).
      if (result?.triggered === false) {
        setNotice(`Alarme não disparado${result.reason ? `: ${result.reason}` : '.'}`);
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao enviar ao hardware simulado');
    } finally {
      setBusy(false);
    }
  };

  const presentCard = () => {
    const body: Record<string, unknown> = { bits: Number(card.bits) };
    if (card.csn !== '') body.csn = card.csn;
    if (card.pac !== '') body.pac = card.pac;
    void send('/api/hardware/hid-card', body);
  };

  const presentWiegand = () => {
    const body: Record<string, unknown> = { card_read_num_bits: Number(wiegand.bits) };
    if (wiegand.value !== '') body.card_read_value = wiegand.value;
    if (wiegand.facility !== '') body.facility_code = Number(wiegand.facility);
    void send('/api/hardware/wiegand-card', body);
  };

  return (
    <div className="rounded-xl border border-line bg-surface p-6 mb-6">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-lg font-bold text-ink">Hardware simulado</h3>
        <button type="button" onClick={() => void load()} disabled={busy} className={button}>
          Recarregar hardware
        </button>
      </div>
      <p className="text-sm text-muted mb-4">
        Injete o que os sensores do leitor reportariam: porta, entradas, alarme e cartões.
      </p>

      {error && (
        <div role="alert" className="mb-4 rounded-lg bg-danger-soft border border-danger-line p-4 text-sm text-danger">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="mb-4 rounded-lg border border-line bg-surface-2 p-3 text-sm text-ink">
          {notice}
        </div>
      )}

      {state && (
        <>
          <div className="grid gap-6 md:grid-cols-2">
            <section aria-label="Portas e SecBoxes">
              <h4 className="text-sm font-bold text-ink mb-2">Portas</h4>
              {state.doors.length === 0 && <p className="text-sm text-muted">Nenhum relé habilitado.</p>}
              <ul className="space-y-2">
                {state.doors.map((door) => (
                  <li key={door.id} className="flex items-center justify-between text-sm text-ink">
                    <span>
                      Porta {door.id}: {door.open ? 'aberta' : 'fechada'} (sensor{' '}
                      {door.sensor_open ? 'aberto' : 'fechado'})
                    </span>
                    <button
                      type="button"
                      className={button}
                      disabled={busy}
                      onClick={() => void send('/api/hardware/door-sensor', { door: door.id, open: !door.sensor_open })}
                    >
                      {door.sensor_open ? `Fechar sensor da porta ${door.id}` : `Abrir sensor da porta ${door.id}`}
                    </button>
                  </li>
                ))}
              </ul>
              {state.sec_boxes.length > 0 && (
                <ul className="mt-2 space-y-1 text-sm text-ink">
                  {state.sec_boxes.map((box) => (
                    <li key={String(box.id)}>
                      SecBox {String(box.id)}: {box.open ? 'aberto' : 'fechado'}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section aria-label="Entradas GPIO">
              <h4 className="text-sm font-bold text-ink mb-2">Entradas GPIO</h4>
              <ul className="space-y-2">
                {state.gpios.map((gpio) => (
                  <li key={gpio.index} className="flex items-center justify-between text-sm text-ink">
                    <span>
                      {gpio.name}: {gpio.value} (repouso {gpio.idle})
                    </span>
                    <button
                      type="button"
                      className={button}
                      disabled={busy}
                      onClick={() => void send('/api/hardware/gpio', { index: gpio.index, value: gpio.value === 1 ? 0 : 1 })}
                    >
                      Inverter {gpio.name}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          </div>

          <div className="mt-6 grid gap-6 md:grid-cols-2">
            <section aria-label="Alarme">
              <h4 className="text-sm font-bold text-ink mb-2">Alarme</h4>
              <p className="text-sm text-ink mb-2">
                {state.alarm.active ? `Ativo (causa ${state.alarm.cause})` : 'Inativo'}
              </p>
              <label htmlFor="hw-alarm-cause" className={label}>
                Causa do alarme
              </label>
              <div className="flex gap-2">
                <select
                  id="hw-alarm-cause"
                  value={alarmCause}
                  onChange={(e) => setAlarmCause(Number(e.target.value))}
                  className={input}
                >
                  {ALARM_CAUSES.map(([cause, name]) => (
                    <option key={cause} value={cause}>
                      {cause} · {name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className={button}
                  disabled={busy}
                  onClick={() => void send('/api/hardware/alarm', { cause: alarmCause })}
                >
                  Disparar alarme
                </button>
              </div>
            </section>

            <section aria-label="Módulo RFID e conexão">
              <h4 className="text-sm font-bold text-ink mb-2">Módulo RFID e conexão</h4>
              <label htmlFor="hw-rfid" className={label}>
                Módulo RFID
              </label>
              <select
                id="hw-rfid"
                value={state.rfid_module}
                disabled={busy}
                onChange={(e) => void send('/api/hardware/rfid-module', { module: e.target.value })}
                className={input}
              >
                {RFID_MODULES.map((module) => (
                  <option key={module} value={module}>
                    {module}
                  </option>
                ))}
              </select>
              <div className="mt-3 flex items-center justify-between text-sm text-ink">
                <span>Teste de conexão: {state.connection_result ? 'alcançável' : 'sem rede'}</span>
                <button
                  type="button"
                  className={button}
                  disabled={busy}
                  onClick={() => void send('/api/hardware/connection', { connection_result: !state.connection_result })}
                >
                  Alternar conexão
                </button>
              </div>
            </section>
          </div>

          <div className="mt-6 grid gap-6 md:grid-cols-2">
            <section aria-label="Cartão HID">
              <h4 className="text-sm font-bold text-ink mb-2">Cartão HID</h4>
              <div className="flex flex-wrap items-end gap-2">
                <div>
                  <label htmlFor="hw-csn" className={label}>
                    CSN
                  </label>
                  <input id="hw-csn" value={card.csn} onChange={(e) => setCard({ ...card, csn: e.target.value })} className={`${input} w-32`} />
                </div>
                <div>
                  <label htmlFor="hw-pac" className={label}>
                    PAC
                  </label>
                  <input id="hw-pac" value={card.pac} onChange={(e) => setCard({ ...card, pac: e.target.value })} className={`${input} w-32`} />
                </div>
                <div>
                  <label htmlFor="hw-bits" className={label}>
                    Bits do cartão
                  </label>
                  <input id="hw-bits" value={card.bits} onChange={(e) => setCard({ ...card, bits: e.target.value })} className={`${input} w-20`} />
                </div>
                <button type="button" className={button} disabled={busy} onClick={presentCard}>
                  Apresentar cartão HID
                </button>
              </div>
              <p className="mt-2 text-sm text-muted">
                Último HID: {state.hid_last_card?.csn ? `${state.hid_last_card.csn} / ${state.hid_last_card.pac ?? ''}` : '—'}
              </p>
            </section>

            <section aria-label="Cartão Wiegand">
              <h4 className="text-sm font-bold text-ink mb-2">Cartão Wiegand</h4>
              <div className="flex flex-wrap items-end gap-2">
                <div>
                  <label htmlFor="hw-wvalue" className={label}>
                    Valor lido
                  </label>
                  <input id="hw-wvalue" value={wiegand.value} onChange={(e) => setWiegand({ ...wiegand, value: e.target.value })} className={`${input} w-36`} />
                </div>
                <div>
                  <label htmlFor="hw-wbits" className={label}>
                    Bits Wiegand
                  </label>
                  <input id="hw-wbits" value={wiegand.bits} onChange={(e) => setWiegand({ ...wiegand, bits: e.target.value })} className={`${input} w-20`} />
                </div>
                <div>
                  <label htmlFor="hw-wfacility" className={label}>
                    Facility code
                  </label>
                  <input id="hw-wfacility" value={wiegand.facility} onChange={(e) => setWiegand({ ...wiegand, facility: e.target.value })} className={`${input} w-24`} />
                </div>
                <button type="button" className={button} disabled={busy} onClick={presentWiegand}>
                  Apresentar cartão Wiegand
                </button>
              </div>
              <p className="mt-2 text-sm text-muted">
                Última leitura: {state.wiegand_last_read?.card_read_value !== undefined ? String(state.wiegand_last_read.card_read_value) : '—'}
              </p>
            </section>
          </div>

          <p className="mt-6 text-sm text-muted">
            Tela: {state.screen.message ?? state.screen.last_message ?? '—'} · Buzzer: {state.buzzer.total_calls} acionamento(s)
            {state.buzzer.active ? ' (tocando)' : ''}
          </p>
        </>
      )}
    </div>
  );
}
