/**
 * 内置术语加载、用户术语读取和保存
 */
import { browser } from 'wxt/browser';
import index from '../data/glossaries/index.json';
import type { MessageResource } from '../i18n/resources';
import {
  GLOSSARY_DIRECTORY_KEY, GLOSSARY_NAME_LIMIT, GLOSSARY_TERM_LIMIT, GLOSSARY_SOURCE_LIMIT,
  GLOSSARY_STORAGE_VERSION, GLOSSARY_TARGET_LIMIT, glossaryTermsKey,
  type GlossaryDirectory, type GlossaryError, type GlossaryLibrary, type GlossaryLibraryInput,
  type GlossaryResult, type GlossaryTerm, type GlossaryTermInput,
} from '../shared/glossary';
import { isTranslationLanguage } from '../shared/languages';
import type { GlossaryMatcherEntry } from './glossary-matcher';

const bundledFiles = import.meta.glob('../data/glossaries/**/*.json', { eager: true, import: 'default' });
let task: Promise<unknown> = Promise.resolve();

class GlossaryFailure extends Error {
  constructor(readonly code: GlossaryError) { super(code); }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new GlossaryFailure('invalid');
  return value as Record<string, unknown>;
}

function text(value: unknown, max = Infinity) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw new GlossaryFailure('invalid');
  return value.trim();
}

function validDomains(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length) throw new GlossaryFailure('invalid');
  const domains = [...new Set(value.map(domain => text(domain, 253).toLowerCase()))];
  if (domains.length === 1 && domains[0] === '*') return domains;
  if (domains.some(domain => !domain.includes('.') || !domain.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)))) {
    throw new GlossaryFailure('invalid');
  }
  return domains;
}

function libraryInput(value: unknown): GlossaryLibraryInput {
  const data = object(value);
  if (typeof data.description !== 'string' || typeof data.enabled !== 'boolean') throw new GlossaryFailure('invalid');
  return { name: text(data.name, GLOSSARY_NAME_LIMIT), description: data.description.trim(), enabled: data.enabled, domains: validDomains(data.domains) };
}

function termInput(value: unknown): GlossaryTermInput {
  const data = object(value);
  if (!isTranslationLanguage(data.targetLanguage)) throw new GlossaryFailure('invalid');
  return { source: text(data.source, GLOSSARY_SOURCE_LIMIT), target: text(data.target, GLOSSARY_TARGET_LIMIT), targetLanguage: data.targetLanguage };
}

function bundledLibrary(entry: (typeof index.glossaries)[number]) {
  const data = object(bundledFiles[`../data/glossaries/${entry.path}`]);
  if (index.schemaVersion !== 2 || data.schemaVersion !== index.schemaVersion || data.id !== entry.id || data.revision !== entry.revision
    || !Array.isArray(data.terms) || typeof data.enabledByDefault !== 'boolean') throw new GlossaryFailure('storage');
  const terms = data.terms.map((term, index): GlossaryTerm => ({ ...termInput(term), id: `${entry.id}-${index + 1}` }));
  const library = {
    id: entry.id, nameKey: text(data.nameKey), descriptionKey: text(data.descriptionKey),
    enabled: data.enabledByDefault, domains: validDomains(data.domains), termCount: terms.length,
  };
  return { library, terms };
}

function builtinLibrary() {
  const entry = index.glossaries.find(item => item.kind === 'builtin');
  if (!entry) throw new GlossaryFailure('storage');
  const { library, terms } = bundledLibrary(entry);
  return { library: { ...library, type: 'builtin' as const, name: '', description: '' }, terms };
}

let builtinCache: ReturnType<typeof builtinLibrary> | undefined;

async function loadDirectory(readMessages: () => Promise<MessageResource>): Promise<GlossaryDirectory> {
  const stored: unknown = (await browser.storage.local.get(GLOSSARY_DIRECTORY_KEY))[GLOSSARY_DIRECTORY_KEY];
  if (stored !== undefined) {
    const directory = object(stored);
    const builtinEnabled = directory.builtinEnabled;
    if (directory.schemaVersion !== GLOSSARY_STORAGE_VERSION || directory.initialized !== true || !Array.isArray(directory.libraries)
      || (builtinEnabled !== undefined && typeof builtinEnabled !== 'boolean')) {
      throw new GlossaryFailure('storage');
    }
    const seen = new Set<string>();
    const libraries = directory.libraries.map((value: unknown) => {
      const library = object(value);
      const id = text(library.id);
      const termCount = library.termCount;
      if (library.type !== 'custom' || seen.has(id) || typeof termCount !== 'number' || !Number.isSafeInteger(termCount) || termCount < 0) {
        throw new GlossaryFailure('storage');
      }
      seen.add(id);
      return { ...libraryInput(library), id, termCount, type: 'custom' as const };
    });
    return { schemaVersion: GLOSSARY_STORAGE_VERSION, initialized: true, builtinEnabled, libraries };
  }
  const messages = await readMessages() as Record<string, { message: string }>;
  const directory: GlossaryDirectory = { schemaVersion: GLOSSARY_STORAGE_VERSION, initialized: true, libraries: [] };
  const changes: Record<string, unknown> = { [GLOSSARY_DIRECTORY_KEY]: directory };
  for (const entry of index.glossaries.filter(item => item.kind === 'example')) {
    const { library: { nameKey, descriptionKey, ...library }, terms } = bundledLibrary(entry);
    if (terms.length > GLOSSARY_TERM_LIMIT) throw new GlossaryFailure('limit');
    directory.libraries.push({ ...library, type: 'custom', name: text(messages[nameKey]?.message), description: messages[descriptionKey]?.message ?? '' });
    changes[glossaryTermsKey(entry.id)] = terms;
  }
  await browser.storage.local.set(changes);
  return directory;
}

async function readTerms(libraryId: string): Promise<GlossaryTerm[]> {
  const key = glossaryTermsKey(libraryId);
  const value: unknown = (await browser.storage.local.get(key))[key];
  if (!Array.isArray(value)) throw new GlossaryFailure('storage');
  return value.map(item => ({ ...termInput(item), id: text(object(item).id) }));
}

// 读取所有启用库及词条
export function loadEnabledGlossaryEntries(
  readMessages: () => Promise<MessageResource>,
): Promise<GlossaryMatcherEntry[]> {
  const result = task.then(async () => {
    const builtin = builtinCache ??= builtinLibrary();
    const directory = await loadDirectory(readMessages);
    const messages = await readMessages() as Record<string, { message: string }>;
    const entries: GlossaryMatcherEntry[] = [];

    const append = (library: GlossaryLibrary, terms: readonly GlossaryTerm[]) => {
      const libraryName = library.nameKey
        ? messages[library.nameKey]?.message ?? library.nameKey
        : library.name;
      for (const term of terms) {
        entries.push({
          source: term.source,
          target: term.target,
          targetLanguage: term.targetLanguage,
          libraryId: library.id,
          libraryName,
          domains: library.domains,
        });
      }
    };

    const builtinEnabled = directory.builtinEnabled ?? builtin.library.enabled;
    if (builtinEnabled) append({ ...builtin.library, enabled: true }, builtin.terms);

    const enabledLibraries = directory.libraries.filter(library => library.enabled);
    const termGroups = await Promise.all(enabledLibraries.map(library => readTerms(library.id)));
    enabledLibraries.forEach((library, index) => append(library, termGroups[index]!));
    return entries;
  });
  task = result.catch(() => undefined);
  return result;
}

async function execute(request: Record<string, unknown>, readMessages: () => Promise<MessageResource>): Promise<GlossaryResult> {
  const builtin = builtinCache ??= builtinLibrary();
  const directory = await loadDirectory(readMessages);
  const list = (): GlossaryLibrary[] => [
    { ...builtin.library, enabled: directory.builtinEnabled ?? builtin.library.enabled },
    ...directory.libraries,
  ];
  const success = (): GlossaryResult => ({ ok: true, libraries: list() });
  const saveDirectory = () => browser.storage.local.set({ [GLOSSARY_DIRECTORY_KEY]: directory });
  if (request.action === 'list') return success();

  if (request.action === 'save-library' && request.libraryId === undefined) {
    const library = { ...libraryInput(request.library), id: crypto.randomUUID(), type: 'custom' as const, termCount: 0 };
    directory.libraries.unshift(library);
    await browser.storage.local.set({ [GLOSSARY_DIRECTORY_KEY]: directory, [glossaryTermsKey(library.id)]: [] });
    return success();
  }

  const libraryId = text(request.libraryId);
  const isBuiltin = libraryId === builtin.library.id;
  const library = directory.libraries.find(item => item.id === libraryId);
  if (!isBuiltin && !library) throw new GlossaryFailure('missing');

  if (request.action === 'terms') {
    const terms = isBuiltin ? builtin.terms : await readTerms(libraryId);
    return { ok: true, libraries: list(), detail: { libraryId, terms } };
  }
  if (request.action === 'set-enabled') {
    if (typeof request.enabled !== 'boolean') throw new GlossaryFailure('invalid');
    if (library) library.enabled = request.enabled;
    else directory.builtinEnabled = request.enabled;
    await saveDirectory();
    return success();
  }
  if (!library) throw new GlossaryFailure('readonly');
  if (request.action === 'save-library') {
    Object.assign(library, libraryInput(request.library));
    await saveDirectory();
    return success();
  }
  if (request.action === 'remove-library') {
    directory.libraries = directory.libraries.filter(item => item.id !== libraryId);
    await saveDirectory();
    // 目录删除成功后再清理词条
    await browser.storage.local.remove(glossaryTermsKey(libraryId)).catch(() => console.warn('Glossary shard cleanup failed'));
    return success();
  }
  if (request.action !== 'save-term' && request.action !== 'remove-term') throw new GlossaryFailure('invalid');

  const terms = await readTerms(libraryId);
  const termId = request.action === 'save-term' && request.termId === undefined ? undefined : text(request.termId);
  const position = termId === undefined ? -1 : terms.findIndex(term => term.id === termId);
  if (termId !== undefined && position === -1) throw new GlossaryFailure('missing');
  if (request.action === 'remove-term') {
    terms.splice(position, 1);
  } else {
    if (termId === undefined && terms.length >= GLOSSARY_TERM_LIMIT) throw new GlossaryFailure('limit');
    const input = termInput(request.term);
    if (terms.some(term => term.id !== termId && term.source === input.source && term.targetLanguage === input.targetLanguage)) {
      throw new GlossaryFailure('duplicate');
    }
    if (termId === undefined) terms.unshift({ ...input, id: crypto.randomUUID() });
    else terms[position] = { ...input, id: termId };
  }
  const changes: Record<string, unknown> = { [glossaryTermsKey(libraryId)]: terms };
  if (library.termCount !== terms.length) {
    library.termCount = terms.length;
    changes[GLOSSARY_DIRECTORY_KEY] = directory;
  }
  await browser.storage.local.set(changes);
  return { ok: true, libraries: list(), detail: { libraryId, terms } };
}

export function runGlossaryRequest(request: unknown, readMessages: () => Promise<MessageResource>): Promise<GlossaryResult> {
  const result = task.then(() => execute(object(request), readMessages)).catch((error: unknown): GlossaryResult => ({
    ok: false, error: error instanceof GlossaryFailure ? error.code : 'storage',
  }));
  task = result;
  return result;
}
