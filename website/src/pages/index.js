import React from 'react';
import clsx from 'clsx';
import Link from '@docusaurus/Link';
import useDocusaurusContext from '@docusaurus/useDocusaurusContext';
import useBaseUrl from '@docusaurus/useBaseUrl';
import Layout from '@theme/Layout';

const highlights = [
  {
    title: 'Agentic coding in your terminal',
    description:
      'Explore, edit, and run code with an autonomous agent that keeps you in control of every tool call.',
    icon: '⌘',
  },
  {
    title: 'NVIDIA NIM powered',
    description:
      'Built around NVIDIA NIM models through an OpenAI-compatible runtime, with configurable reasoning and context.',
    icon: '⚡',
  },
  {
    title: 'Safe by default',
    description:
      'Workspace trust, approval policies, macOS Seatbelt, and container sandboxes keep changes contained.',
    icon: '🛡',
  },
  {
    title: 'Extensible',
    description:
      'MCP servers, agent skills, hooks, extensions, ACP, and a background hub extend the core runtime.',
    icon: '🧩',
  },
];

function Highlight({title, description, icon}) {
  return (
    <div className={clsx('col col--6')}>
      <div className="featureCard padding-horiz--md padding-vert--md margin-bottom--md">
        <h3>
          <span aria-hidden="true">{icon}</span> {title}
        </h3>
        <p>{description}</p>
      </div>
    </div>
  );
}

export default function Home() {
  const {siteConfig} = useDocusaurusContext();
  const docsUrl = useBaseUrl('/docs/intro');
  const installUrl = useBaseUrl('/docs/getting-started/installation');
  const cliUrl = useBaseUrl('/docs/reference/cli');

  return (
    <Layout title={siteConfig.title} description={siteConfig.tagline}>
      <header className="hero hero--primary">
        <div className="container">
          <img
            src={useBaseUrl('img/logo.svg')}
            alt="M31A logo"
            width="96"
            height="96"
          />
          <h1 className="hero__title">M31A</h1>
          <p className="hero__subtitle">
            An open-source, MIT-licensed agentic coding terminal built by Eshan
            Roy and powered by NVIDIA NIM models. Terminal-first, extensible,
            and safe by default.
          </p>
          <div className="buttons">
            <Link className="button button--primary button--lg" to={docsUrl}>
              Read the docs
            </Link>
            <Link
              className="button button--secondary button--lg"
              to={installUrl}>
              Install M31A
            </Link>
            <Link
              className="button button--secondary button--lg"
              to={cliUrl}>
              CLI reference
            </Link>
          </div>
          <p className="margin-top--md">
            <code>npx m31a</code> &nbsp;·&nbsp; Node.js 20 or newer &nbsp;·&nbsp;{' '}
            <code>NVIDIA_API_KEY</code> required
          </p>
        </div>
      </header>

      <main>
        <section className="container padding-vert--lg">
          <div className="row">
            {highlights.map((item) => (
              <Highlight key={item.title} {...item} />
            ))}
          </div>
        </section>

        <section className="container padding-vert--lg">
          <h2>Start in three commands</h2>
          <pre>
            <code>{`npm install -g m31a
export NVIDIA_API_KEY="nvapi-..."
m31a`}</code>
          </pre>
          <p>
            New to the project? Follow the{' '}
            <Link to={useBaseUrl('/docs/getting-started/quickstart')}>
              quickstart guide
            </Link>{' '}
            for a guided first session.
          </p>
        </section>
      </main>
    </Layout>
  );
}
