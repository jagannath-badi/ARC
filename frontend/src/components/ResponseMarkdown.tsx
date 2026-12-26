import React, { useEffect, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { normalizeProseContent } from '../utils/mathNormalizer';

function extractTextContent(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractTextContent).join('');
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractTextContent(node.props.children);
  }
  return '';
}

const CodeBlockFrame: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [copied, setCopied] = useState(false);

  let language = 'code';
  if (React.isValidElement<{ className?: string }>(children)) {
    const match = /language-([^\s]+)/.exec(children.props.className || '');
    if (match?.[1]) language = match[1];
  }

  const handleCopyCode = () => {
    const codeText = extractTextContent(children).replace(/\n$/, '');
    void navigator.clipboard?.writeText(codeText).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }).catch(() => {});
  };

  return (
    <div className="code">
      <div className="ch">
        <span>{language}</span>
        <button type="button" className="tb" onClick={handleCopyCode}>
          <svg
            className="ic"
            width={14}
            height={14}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            {copied ? (
              <path d="m5 12 5 5 9-10" />
            ) : (
              <>
                <rect x="9" y="9" width="11" height="11" rx="2.5" />
                <path d="M5 15V6a2 2 0 0 1 2-2h8" />
              </>
            )}
          </svg>
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre>{children}</pre>
    </div>
  );
};

const markdownComponents: Components = {
  // Never give the browser a URL supplied by Markdown, including during streaming.
  img: ({ alt }) => alt || null,
  p: ({ children, ...props }) => <p {...props}>{children}</p>,
  li: ({ children, ...props }) => <li {...props}>{children}</li>,
  span: ({ children, className, ...props }) => (
    <span className={className} {...props}>
      {children}
    </span>
  ),
  strong: ({ children, ...props }) => <strong {...props}>{children}</strong>,
  em: ({ children, ...props }) => <em {...props}>{children}</em>,
  h1: ({ children, ...props }) => <h1 {...props}>{children}</h1>,
  h2: ({ children, ...props }) => <h2 {...props}>{children}</h2>,
  h3: ({ children, ...props }) => <h3 {...props}>{children}</h3>,
  h4: ({ children, ...props }) => <h4 {...props}>{children}</h4>,
  ul: ({ children, ...props }) => <ul {...props}>{children}</ul>,
  ol: ({ children, start, ...props }) => (
    <ol start={start} {...props}>
      {children}
    </ol>
  ),
  blockquote: ({ children, ...props }) => <blockquote {...props}>{children}</blockquote>,
  code: ({ className, children, ...props }) => (
    <code className={className} {...props}>
      {children}
    </code>
  ),
  pre: ({ children }) => <CodeBlockFrame>{children}</CodeBlockFrame>,
  table: ({ node: _node, ...props }) => (
    <div className="tw">
      <table {...props} />
    </div>
  ),
  thead: ({ node: _node, ...props }) => <thead {...props} />,
  th: ({ node: _node, ...props }) => <th {...props} />,
  tbody: ({ node: _node, ...props }) => <tbody {...props} />,
  tr: ({ node: _node, ...props }) => <tr {...props} />,
  td: ({ node: _node, ...props }) => <td {...props} />,
  a: ({ children, href, ...props }) => {
    const safeHref =
      typeof href === 'string' && /^(https?:|mailto:|#)/i.test(href.trim()) ? href.trim() : undefined;
    return (
      <a href={safeHref} target="_blank" rel="noreferrer noopener" {...props}>
        {children}
      </a>
    );
  },
};

export default function ResponseMarkdown({
  content,
  isStreaming,
  onRendered,
}: {
  content: string;
  isStreaming: boolean;
  onRendered?: () => void;
}) {
  useEffect(() => {
    onRendered?.();
  }, [content, isStreaming, onRendered]);

  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[
        [rehypeKatex, { throwOnError: false, errorColor: '#a0afa1', strict: false }],
      ]}
      components={markdownComponents}
    >
      {normalizeProseContent(content, { isStreaming })}
    </ReactMarkdown>
  );
}
