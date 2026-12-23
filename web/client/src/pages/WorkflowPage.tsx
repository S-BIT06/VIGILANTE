import React from 'react';
import { PageHead } from '../components/layout/PageHead';
import { WorkflowMap } from '../components/dashboard/WorkflowMap';
import { Wave } from '../components/ui/Motion';

/** The workflow on its own page: the fixed, live map of the whole system. */
export const WorkflowPage: React.FC = () => (
  <div className="page">
    <PageHead>
      <h1 className="page-title"><Wave>Workflow</Wave></h1>
    </PageHead>
    <WorkflowMap />
  </div>
);
