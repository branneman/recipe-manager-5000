import { createHashRouter } from 'react-router'

import MealPlans from './pages/meal-plans'
import EditMealPlan from './pages/meal-plans/edit'
import ViewMealPlan from './pages/meal-plans/view'
import Recipes from './pages/recipes'
import EditRecipe from './pages/recipes/edit'
import SelectRecipe from './pages/recipes/select'
import ViewRecipe from './pages/recipes/view'
import ShoppingList from './pages/shopping-list'

import App from './components/app'
import Auth from './components/auth'

export const router = createHashRouter([
  {
    path: '/',
    element: (
      <Auth>
        <App />
      </Auth>
    ),
    children: [
      {
        index: true,
        element: <MealPlans />,
      },
      {
        path: 'recipes',
        element: <Recipes />,
      },
      {
        path: 'recipe/:id',
        element: <ViewRecipe />,
      },
      {
        path: 'recipe/edit/:id',
        element: <EditRecipe />,
      },
      {
        path: 'meal-plans',
        element: <MealPlans />,
      },
      {
        path: 'meal-plans/:id',
        element: <ViewMealPlan />,
      },
      {
        path: 'meal-plans/edit/:id',
        element: <EditMealPlan />,
      },
      {
        path: 'meal-plans/select-recipe/:id/:day/:meal',
        element: <SelectRecipe />,
      },
      {
        path: 'shopping-list',
        element: <ShoppingList />,
      },
      {
        path: '*',
        element: <p>404 Page Not Found</p>,
      },
    ],
  },
])
