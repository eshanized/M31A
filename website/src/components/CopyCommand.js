import React, {useState} from 'react';
import clsx from 'clsx';

/** A terminal-style command bar with a working copy button. */
export default function CopyCommand({command, className}) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className={clsx('m31-cmd', className)}>
      <code>
        <span className="m31-cmd-prompt">$</span> {command}
      </code>
      <button
        type="button"
        className={clsx('m31-cmd-copy', copied && 'm31-cmd-copy--done')}
        onClick={copy}
        aria-label={`Copy command: ${command}`}>
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}
