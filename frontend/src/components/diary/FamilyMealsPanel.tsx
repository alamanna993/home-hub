import { useState } from 'react'
import toast from 'react-hot-toast'
import { Panel } from '../ui'
import { errorText } from '../../lib/api'
import { saveDiaryProfile, type DiaryProfile } from '../../lib/diary'

/** Whether the household meal plan's meals go into this person's diary. Saves as soon as it's switched. */
export default function FamilyMealsPanel({ profile }: { profile: DiaryProfile }) {
  const [on, setOn] = useState(profile.family_meals)

  async function toggle(v: boolean) {
    setOn(v)
    try {
      await saveDiaryProfile({ family_meals: v })
      toast.success(v ? 'Family meals will go into your diary' : "Family meals won't be added anymore")
    } catch (e) { setOn(!v); toast.error(errorText(e)) }
  }

  return (
    <Panel title="Family meals" description="What the family plans in the Meal plan, added to your diary once it's mealtime.">
      <label className="flex items-start gap-2.5 text-sm text-ink">
        <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-[rgb(var(--action))]" checked={on}
          onChange={e => toggle(e.target.checked)} />
        <span>
          Add one serving of each planned meal to my diary
          <span className="mt-0.5 block text-ui text-muted">
            Ate something else? Remove it from your day and it won't come back. Meals you've already logged yourself are left alone.
          </span>
        </span>
      </label>
    </Panel>
  )
}
