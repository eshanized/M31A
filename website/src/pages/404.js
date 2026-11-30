import React from 'react';
import Link from '@docusaurus/Link';
import useBaseUrl from '@docusaurus/useBaseUrl';
import Layout from '@theme/Layout';
import Icon from '../components/Icons';

export default function NotFound() {
  const baseUrl = useBaseUrl('/');

  return (
    <Layout title="Page not found" description="This M31A documentation page could not be found.">
      <main className="m31-notfound">
        <div className="m31-hero-grid" />
        <div className="container m31-notfound-inner">
          <span className="m31-kicker">404 · Lost in context</span>
          <h1>This page is not in the workspace.</h1>
          <p>
            The link may be outdated, or the page may have moved while the docs
            were being expanded. Try the documentation home or use the sidebar
            to find your way.
          </p>
          <div className="m31-hero-actions">
            <Link className="m31-button m31-button--primary" to={baseUrl}>
              Documentation home <Icon name="arrow" size={18} />
            </Link>
            <Link className="m31-button m31-button--ghost" to={`${baseUrl}docs/intro`}>
              Overview
            </Link>
          </div>
        </div>
      </main>
    </Layout>
  );
}
