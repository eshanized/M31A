import React from 'react';
import Link from '@docusaurus/Link';
import useBaseUrl from '@docusaurus/useBaseUrl';
import Icon from './Icons';

/**
 * Card grid for documentation landing pages.
 * `to` values are site-relative routes (for example 'docs/guides/mcp').
 */
export default function DocCards({items = []}) {
  const baseUrl = useBaseUrl('/');

  return (
    <div className="m31-doc-cards">
      {items.map((item) => {
        const href = item.href;
        const target = href ?? `${baseUrl}${item.to.replace(/^\//, '')}`;
        const body = (
          <>
            <span className="m31-doc-card-icon">
              <Icon name={item.icon ?? 'book'} size={22} />
            </span>
            {item.tag && <span className="m31-doc-card-tag">{item.tag}</span>}
            <h3>{item.title}</h3>
            <p>{item.description}</p>
            <span className="m31-doc-card-more">
              {href ? 'Open link' : 'Read more'} <Icon name="arrow" size={16} />
            </span>
          </>
        );
        return href ? (
          <a key={item.title} className="m31-doc-card" href={href}>
            {body}
          </a>
        ) : (
          <Link key={item.title} className="m31-doc-card" to={target}>
            {body}
          </Link>
        );
      })}
    </div>
  );
}
