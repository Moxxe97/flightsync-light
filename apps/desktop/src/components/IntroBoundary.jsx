// Any error in the year globe intro opens the app instead of an error screen.
// Kept apart from YearGlobe so the globe (map data and drawing code) can load
// lazily inside it — a failed load is caught here too.
import { Component } from 'react';

export default class IntroBoundary extends Component {
  constructor(props) { super(props); this.state = { failed: false }; }
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(err) {
    console.warn('[year globe] intro skipped:', err);
    this.props.onError?.();
  }
  render() { return this.state.failed ? null : this.props.children; }
}
