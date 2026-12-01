import { Route, Routes } from 'react-router-dom'
import DiaryDay from './diary/DiaryDay'
import Progress from './diary/Progress'
import WeightPage from './diary/WeightPage'
import DiarySetup from './diary/DiarySetup'
import FastingPage from './diary/FastingPage'

/** The food diary: private to each person, separate from the household pages. */
export default function Diary() {
  return (
    <Routes>
      <Route index element={<DiaryDay />} />
      <Route path="progress" element={<Progress />} />
      <Route path="weight" element={<WeightPage />} />
      <Route path="fasting" element={<FastingPage />} />
      <Route path="setup" element={<DiarySetup />} />
    </Routes>
  )
}
