'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Modal } from './ui';

export interface Target {
  id: string;
  name: string;
}

/** One click to the new application form, asking for the project only when there is a choice. */
export function NewApplicationAction({ targets, canCreate }: { targets: Target[]; canCreate: boolean }) {
  const [choosing, setChoosing] = useState(false);
  if (targets.length === 0) {
    return canCreate ? (
      <Link href="/projetos" className="btn-launch">
        Criar um projeto
      </Link>
    ) : null;
  }
  if (targets.length === 1) {
    return (
      <Link href={`/projetos/${targets[0]!.id}/novo`} className="btn-launch">
        Nova aplicação
      </Link>
    );
  }
  return (
    <>
      <button type="button" className="btn-launch" onClick={() => setChoosing(true)}>
        Nova aplicação
      </button>
      <Modal title="Em qual projeto?" open={choosing} onClose={() => setChoosing(false)}>
        <ul className="flex flex-col gap-2">
          {targets.map((project) => (
            <li key={project.id}>
              <Link href={`/projetos/${project.id}/novo`} className="btn w-full justify-start">
                {project.name}
              </Link>
            </li>
          ))}
        </ul>
      </Modal>
    </>
  );
}
