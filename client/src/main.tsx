import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import './index.css';
import Home from './pages/Home';
import GroupPage from './pages/GroupPage';
import ClayShapes from './components/ClayShapes';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ClayShapes />
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/grup/:groupId" element={<GroupPage />} />
      </Routes>
    </BrowserRouter>
  </StrictMode>
);
