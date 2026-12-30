'use client';

import { LIMITS } from '@oxcloud/config/limits';
import type { AppType } from '@oxcloud/contracts/states';
import { formatCpu, formatMemory } from '@/lib/format';
import type { ServiceSettings } from '@/lib/types';
import { Field } from './ui';

export const runtimeLabel: Record<ServiceSettings['runtime'], string> = {
  node: 'Node.js',
  python: 'Python',
  static: 'Site estático',
  dockerfile: 'Dockerfile do repositório',
};

const CPU_OPTIONS = [100, 250, 500, 1000, 2000].filter((value) => value <= LIMITS.container.maxCpuMillis);
const MEMORY_OPTIONS = [64, 128, 256, 512, 1024, 2048].filter(
  (value) => value <= LIMITS.container.maxMemoryMb,
);

export function defaultSettings(type: AppType): ServiceSettings {
  const base: ServiceSettings = {
    runtime: type === 'site' ? 'static' : type === 'bot' ? 'python' : 'node',
    rootDir: '',
    buildCommand: null,
    startCommand: type === 'site' ? null : type === 'bot' ? 'python -u bot.py' : 'node server.js',
    outputDir: null,
    port: type === 'bot' ? null : type === 'site' ? 8080 : 3000,
    healthPath: type === 'bot' ? null : type === 'site' ? '/' : '/healthz',
    startupTimeoutSec: LIMITS.deploy.defaultStartupTimeoutSec,
    cpuMillis: 250,
    memoryMb: 256,
    volumeMountPath: null,
  };
  return base;
}

export function SettingsFields({
  type,
  value,
  onChange,
  disabled = false,
  showRootDir = true,
}: {
  type: AppType;
  value: ServiceSettings;
  onChange: (next: ServiceSettings) => void;
  disabled?: boolean;
  showRootDir?: boolean;
}) {
  const set = <K extends keyof ServiceSettings>(key: K, next: ServiceSettings[K]) =>
    onChange({ ...value, [key]: next });
  const text = (key: 'buildCommand' | 'startCommand' | 'outputDir', raw: string) =>
    set(key, raw.trim() ? raw : null);
  const runtimes = (Object.keys(runtimeLabel) as ServiceSettings['runtime'][]).filter((runtime) =>
    type === 'bot'
      ? runtime !== 'static'
      : type === 'site'
        ? runtime === 'static' || runtime === 'dockerfile'
        : true,
  );
  const recipe = value.runtime !== 'dockerfile';

  return (
    <fieldset disabled={disabled} className="grid gap-4 sm:grid-cols-2">
      <Field label="Receita de construção">
        {(props) => (
          <select
            {...props}
            className="input"
            value={value.runtime}
            onChange={(event) => set('runtime', event.target.value as ServiceSettings['runtime'])}
          >
            {runtimes.map((runtime) => (
              <option key={runtime} value={runtime}>
                {runtimeLabel[runtime]}
              </option>
            ))}
          </select>
        )}
      </Field>
      {showRootDir ? (
        <Field label="Pasta dentro do repositório" hint="Vazio usa a raiz. Útil em monorepos.">
          {(props) => (
            <input
              {...props}
              className="input font-mono"
              value={value.rootDir}
              onChange={(event) => set('rootDir', event.target.value.trim())}
              placeholder="apps/api"
            />
          )}
        </Field>
      ) : null}
      {recipe && value.runtime !== 'static' ? (
        <Field label="Comando de início" hint="Executado como processo principal do contêiner.">
          {(props) => (
            <input
              {...props}
              className="input font-mono"
              value={value.startCommand ?? ''}
              onChange={(event) => text('startCommand', event.target.value)}
            />
          )}
        </Field>
      ) : null}
      {recipe ? (
        <Field label="Comando de construção" hint="Opcional.">
          {(props) => (
            <input
              {...props}
              className="input font-mono"
              value={value.buildCommand ?? ''}
              onChange={(event) => text('buildCommand', event.target.value)}
              placeholder="npm run build"
            />
          )}
        </Field>
      ) : null}
      {value.runtime === 'static' ? (
        <Field label="Pasta publicada" hint="Vazio publica os arquivos da pasta do projeto.">
          {(props) => (
            <input
              {...props}
              className="input font-mono"
              value={value.outputDir ?? ''}
              onChange={(event) => text('outputDir', event.target.value)}
              placeholder="dist"
            />
          )}
        </Field>
      ) : null}
      {type !== 'bot' ? (
        <>
          <Field label="Porta interna" hint="A plataforma define a variável PORT com este valor.">
            {(props) => (
              <input
                {...props}
                className="input"
                type="number"
                min={1024}
                max={65535}
                value={value.port ?? ''}
                onChange={(event) => set('port', event.target.value ? Number(event.target.value) : null)}
              />
            )}
          </Field>
          <Field label="Caminho de saúde" hint="Precisa responder com sucesso antes de receber tráfego.">
            {(props) => (
              <input
                {...props}
                className="input font-mono"
                value={value.healthPath ?? ''}
                onChange={(event) => set('healthPath', event.target.value.trim() || null)}
              />
            )}
          </Field>
        </>
      ) : null}
      <Field label="Tempo máximo para iniciar (s)">
        {(props) => (
          <input
            {...props}
            className="input"
            type="number"
            min={LIMITS.deploy.minStartupTimeoutSec}
            max={LIMITS.deploy.maxStartupTimeoutSec}
            value={value.startupTimeoutSec}
            onChange={(event) => set('startupTimeoutSec', Number(event.target.value))}
          />
        )}
      </Field>
      <Field label="CPU">
        {(props) => (
          <select
            {...props}
            className="input"
            value={value.cpuMillis}
            onChange={(event) => set('cpuMillis', Number(event.target.value))}
          >
            {[...new Set([...CPU_OPTIONS, value.cpuMillis])]
              .sort((a, b) => a - b)
              .map((option) => (
                <option key={option} value={option}>
                  {formatCpu(option)}
                </option>
              ))}
          </select>
        )}
      </Field>
      <Field label="Memória">
        {(props) => (
          <select
            {...props}
            className="input"
            value={value.memoryMb}
            onChange={(event) => set('memoryMb', Number(event.target.value))}
          >
            {[...new Set([...MEMORY_OPTIONS, value.memoryMb])]
              .sort((a, b) => a - b)
              .map((option) => (
                <option key={option} value={option}>
                  {formatMemory(option)}
                </option>
              ))}
          </select>
        )}
      </Field>
      <label className="flex items-start gap-2 sm:col-span-2">
        <input
          type="checkbox"
          className="mt-1"
          checked={value.volumeMountPath === '/data'}
          onChange={(event) => set('volumeMountPath', event.target.checked ? '/data' : null)}
        />
        <span>
          Guardar arquivos em <code className="font-mono">/data</code>
          <span className="block text-[0.8125rem] text-muted">
            Os arquivos sobrevivem às publicações. Com volume, a troca de versão tem uma breve interrupção.
          </span>
        </span>
      </label>
    </fieldset>
  );
}
