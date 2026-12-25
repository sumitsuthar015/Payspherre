import Icon from './Icon.jsx';

export default function EmptyState({ icon = 'activity', title, description, actionLabel, onAction }) {
  return (
    <div className="empty-state" role="status">
      <span className="empty-state-icon" aria-hidden="true"><Icon name={icon} /></span>
      <h3>{title}</h3>
      {description && <p className="muted">{description}</p>}
      {actionLabel && onAction && (
        <button type="button" className="ghost sm-btn" onClick={onAction}>{actionLabel}</button>
      )}
    </div>
  );
}
