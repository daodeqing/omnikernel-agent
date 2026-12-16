import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';

/** Match known filenames locally. Never interpolate arbitrary names or file contents into prompts. */
export function HomeSuggestions({ sessionId, fill }: { sessionId: string; fill: (text: string) => void }) {
  const en = useI18n().locale === 'en';
  const [entries, setEntries] = useState<Set<string>>();
  useEffect(() => {
    let live = true;
    void api.listWorkspaceFiles(sessionId).then(({ entries }) => {
      if (live) setEntries(new Set(entries.map(item => item.name.toLowerCase())));
    }).catch(() => { if (live) setEntries(new Set()); });
    return () => { live = false; };
  }, [sessionId]);
  if (!entries) return null;
  const has = (...names: string[]) => names.some(name => entries.has(name));
  const suggestions = [
    has('readme.md','readme','readme.txt') && (en ? 'Summarize setup steps from the README' : '根据 README 整理项目启动步骤'),
    has('package.json','cargo.toml','pyproject.toml','go.mod') && (en ? 'Find the commands for building and testing' : '找出构建和测试命令'),
    has('test','tests','__tests__') && (en ? 'Find gaps in test coverage' : '查看现有测试还缺哪些用例'),
    has('docs','documentation') && (en ? 'Create a reading guide for the project docs' : '整理项目文档的阅读顺序'),
    entries.size ? (en ? 'Explain the project structure' : '介绍这个项目的结构') : (en ? 'Help me outline a new project' : '帮我梳理新项目的需求'),
  ].filter((s): s is string => !!s).slice(0,3);
  return <div className="home-suggestions" data-testid="home-suggestions">
    {suggestions.map(text => <button type="button" key={text} onClick={() => fill(text)}>{text}</button>)}
  </div>;
}
