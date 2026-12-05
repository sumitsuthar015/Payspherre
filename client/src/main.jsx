import { createRoot } from 'react-dom/client';
import Bank from './Bank.jsx';
import Admin from './Admin.jsx';
import Upi from './Upi.jsx';
import './style.css';

const path = window.location.pathname;
const Page = path.startsWith('/admin') ? Admin : path.startsWith('/upi') ? Upi : Bank;
createRoot(document.getElementById('root')).render(<Page />);
